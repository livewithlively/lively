#!/usr/bin/env node
// lively-mcp-local(#899) 유닛 — MCP stdio 프로토콜 + 레지스트리 확장점을 스트림으로 검증한다.
//  실행: node kit/cli/lively-mcp-local.test.mjs   (npm test 체인에 포함)
//  실제 ~/.lively·네트워크 무접촉 — serveMcpLocal 을 인메모리 PassThrough 로 구동한다.
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";  // ⚠ 절대경로 동적 import 는 반드시 file:// URL 로 — 윈도우는 "d:" 를 프로토콜로 읽는다(#1510)
import { join } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";

// ── 토큰/주소 우선순위 검증용 거치대(#3728) ──
//  모듈이 LIVELY 경로를 **import 시점에** 굳히므로 반드시 동적 import 앞에 세워 둔다.
const TMP_HOME = mkdtempSync(join(tmpdir(), "mcplocal-"));
const TMP_LIVELY = join(TMP_HOME, ".lively");
mkdirSync(TMP_LIVELY, { recursive: true });
const setGw = (u) => writeFileSync(join(TMP_LIVELY, "gateway-url"), u + "\n");
const setTok = (t) => writeFileSync(join(TMP_LIVELY, "token"), t + "\n");
const rmTok = () => { try { unlinkSync(join(TMP_LIVELY, "token")); } catch { /* */ } };
process.env.LIVELY_HOME = TMP_HOME;
//  ⚠ 이 테스트는 env 를 읽는다 — 자기가 읽는 변수를 **전부** 스크럽해야 한다(#2251 선례).
//   라이블리 세션 **안에서** 돌리면 게이트웨이가 pane 에 심은 진짜 LIVELY_MCP_TOKEN 이
//   상속돼 우선순위 케이스가 조용히 진짜 토큰을 집는다(CI 는 깨끗한 env 라 안 잡힌다).
delete process.env.LIVELY_GATEWAY_URL;
delete process.env.LIVELY_TOKEN;
delete process.env.LIVELY_MCP_TOKEN;
delete process.env.LIVELY_SESSION_ASSET_FILE;
delete process.env.LIVELY_ASSET_SCOPE;

const HERE = join(fileURLToPath(import.meta.url), "..");
const { serveMcpLocal, TOOLS, registerTool, makeCtx, handleCall, toolSpec } = await import(pathToFileURL(join(HERE, "lively-mcp-local.mjs")));

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.error(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const check = (n, cond, why) => (cond ? ok(n) : bad(n, why || "조건 불만족"));

// ── 서버를 인메모리 스트림으로 구동, 요청/응답을 라인 단위로 짝짓는 헬퍼 ──
function makeServer() {
  const input = new PassThrough(), output = new PassThrough();
  const queue = [], waiters = [];
  let buf = "";
  output.on("data", (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (waiters.length) waiters.shift()(msg); else queue.push(msg);
    }
  });
  const done = serveMcpLocal({ input, output });
  const next = () => new Promise((res) => (queue.length ? res(queue.shift()) : waiters.push(res)));
  const send = (obj) => input.write(JSON.stringify(obj) + "\n");
  const rpc = (method, params, id = 1) => { send({ jsonrpc: "2.0", id, method, params }); return next(); };
  const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
  return { rpc, notify, send, close: () => input.end(), done };
}

const S = makeServer();

// id 를 케이스마다 증가시켜(응답 짝짓기 안전) rpc 를 감싼다.
let _id = 0;
const rpc1 = (s, method, params) => s.rpc(method, params, ++_id);

(async () => {
  // 1) initialize
  const init = await rpc1(S, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
  check("initialize: serverInfo.name", init.result?.serverInfo?.name === "lively-local", JSON.stringify(init.result?.serverInfo));
  check("initialize: 버전협상 echo", init.result?.protocolVersion === "2025-06-18", init.result?.protocolVersion);
  check("initialize: tools capability", !!init.result?.capabilities?.tools, "no tools cap");

  // 2) 알림은 응답이 없어야(notifications/initialized)
  S.notify("notifications/initialized", {});

  // 3) 빌트인 레포 툴(#900) — repo_list·repo_worktree·repo_worktree_remove 3종이 기본 등록됨
  const builtin = await rpc1(S, "tools/list", {});
  const builtinNames = (builtin.result?.tools || []).map((t) => t.name);
  const BASELINE = builtinNames.length;
  check("tools/list: 빌트인 레포 툴 5종(list·worktree·remove·pin·pin_remove)",
    ["lively_local_repo_list", "lively_local_repo_worktree", "lively_local_repo_worktree_remove", "lively_local_repo_pin", "lively_local_repo_pin_remove"].every((n) => builtinNames.includes(n)),
    builtinNames.join(","));
  check("tools/list: repo_worktree 스키마 repo required", (() => { const t = builtin.result.tools.find((x) => x.name === "lively_local_repo_worktree"); return !!(t && t.inputSchema?.required?.includes("repo")); })(), "no repo required");
  // _meta.alwaysLoad(#918) — 코드 작업 진입점 2종만 스키마가 항상 실린다(나머지는 deferred 유지 = 컨텍스트 절약).
  //  이 목록이 늘어나면 tool search 의 이점이 사라지므로 '정확히 2종'으로 고정 검증한다.
  const alwaysOn = (builtin.result?.tools || []).filter((t) => t._meta?.["anthropic/alwaysLoad"] === true).map((t) => t.name).sort();
  check("tools/list: _meta.alwaysLoad 는 repo_list·repo_worktree 2종뿐",
    alwaysOn.join(",") === "lively_local_repo_list,lively_local_repo_worktree", alwaysOn.join(",") || "(없음)");

  // 4) ★확장점★ — 배열에 항목 하나 추가하면 그게 곧 list/call 에 반영된다
  registerTool({
    name: "lively_local_echo",
    title: "에코",
    description: "테스트용 에코",
    inputSchema: { type: "object", properties: { msg: { type: "string" } }, required: ["msg"], additionalProperties: false },
    handler: (args, ctx) => ctx.text("echo:" + args.msg),
  });
  registerTool({
    name: "lively_local_nodever",
    description: "로컬 프로세스에서 node -v 를 실행(로컬 실행 검증)",
    inputSchema: { type: "object", properties: {} },
    handler: (_a, ctx) => ctx.text(ctx.sh(process.execPath, ["-v"]).stdout.trim()),
  });
  registerTool({
    name: "lively_local_boom",
    description: "테스트용 throw",
    inputSchema: { type: "object", properties: {} },
    handler: () => { throw new Error("의도된 실패"); },
  });

  const list = await rpc1(S, "tools/list", {});
  const names = (list.result?.tools || []).map((t) => t.name);
  check("tools/list: 추가한 툴 3개 노출(빌트인 위에 누적)", names.length === BASELINE + 3 && names.includes("lively_local_echo"), names.join(","));
  const echoSpec = list.result.tools.find((t) => t.name === "lively_local_echo");
  check("tools/list: spec 에 description·inputSchema", !!echoSpec.description && echoSpec.inputSchema?.type === "object", JSON.stringify(echoSpec));
  check("tools/list: title 투영", echoSpec.title === "에코", echoSpec.title);

  // 5) tools/call 정상
  const call = await rpc1(S, "tools/call", { name: "lively_local_echo", arguments: { msg: "hi" } });
  check("tools/call: 정상 결과", call.result?.content?.[0]?.text === "echo:hi", JSON.stringify(call.result));
  check("tools/call: isError 없음", !call.result?.isError, "isError set");

  // 6) 로컬 실행(sh) — node -v 가 실제로 돈다
  const nv = await rpc1(S, "tools/call", { name: "lively_local_nodever", arguments: {} });
  check("tools/call: 로컬 sh 실행", /^v\d+\./.test(nv.result?.content?.[0]?.text || ""), nv.result?.content?.[0]?.text);

  // 7) 필수 인자 누락 → tool-error(isError), 프로토콜 error 아님
  const miss = await rpc1(S, "tools/call", { name: "lively_local_echo", arguments: {} });
  check("tools/call: 필수인자 누락 isError", miss.result?.isError === true && /필수 인자/.test(miss.result.content[0].text), JSON.stringify(miss.result));

  // 7-b) 빌트인 repo_worktree 도 repo 누락 시 isError(스키마 검증이 빌트인에도 적용 — 네트워크/git 무접촉)
  const wtMiss = await rpc1(S, "tools/call", { name: "lively_local_repo_worktree", arguments: {} });
  check("repo_worktree: repo 누락 isError", wtMiss.result?.isError === true && /필수 인자/.test(wtMiss.result.content[0].text), JSON.stringify(wtMiss.result));

  // 8) 알 수 없는 툴 → isError
  const unk = await rpc1(S, "tools/call", { name: "nope", arguments: {} });
  check("tools/call: 미지의 툴 isError", unk.result?.isError === true, JSON.stringify(unk.result));

  // 9) handler throw → isError, 서버는 살아있음
  const boom = await rpc1(S, "tools/call", { name: "lively_local_boom", arguments: {} });
  check("tools/call: handler throw 격리", boom.result?.isError === true && /의도된 실패/.test(boom.result.content[0].text), JSON.stringify(boom.result));
  const after = await rpc1(S, "tools/list", {});
  check("서버 생존: throw 후에도 응답", Array.isArray(after.result?.tools), "dead");

  // 10) ping
  const ping = await rpc1(S, "ping", {});
  check("ping: 빈 result", ping.result && Object.keys(ping.result).length === 0, JSON.stringify(ping.result));

  // 11) 미지의 메서드(id 있음) → JSON-RPC error -32601
  const badm = await rpc1(S, "no/such", {});
  check("미지 메서드 → -32601", badm.error?.code === -32601, JSON.stringify(badm));

  // 12) 잘못된 JSON 라인은 무시(크래시 없음)
  S.send("this is not json");
  const stillAlive = await rpc1(S, "ping", {});
  check("깨진 라인 내성", !!stillAlive.result, "crashed on bad json");

  // 13) handleCall 반환값 정규화 — 단위
  registerTool({ name: "lively_local_str", description: "s", inputSchema: { type: "object" }, handler: () => "plain" });
  registerTool({ name: "lively_local_obj", description: "o", inputSchema: { type: "object" }, handler: () => ({ a: 1 }) });
  registerTool({ name: "lively_local_null", description: "n", inputSchema: { type: "object" }, handler: () => null });
  const r1 = await handleCall("lively_local_str", {});
  const r2 = await handleCall("lively_local_obj", {});
  const r3 = await handleCall("lively_local_null", {});
  check("정규화: string → text", r1.content[0].text === "plain", JSON.stringify(r1));
  check("정규화: object → JSON text", JSON.parse(r2.content[0].text).a === 1, JSON.stringify(r2));
  check("정규화: null → (완료)", r3.content[0].text === "(완료)", JSON.stringify(r3));

  // 14) toolSpec 은 handler 를 노출하지 않는다(직렬화 누수 방지)
  const spec = toolSpec({ name: "x", description: "d", inputSchema: { type: "object" }, handler: () => {} });
  check("toolSpec: handler 미노출", spec.handler === undefined && spec.name === "x", JSON.stringify(Object.keys(spec)));

  // 15) ★회귀(#3728)★ — 주소와 토큰은 **한 출처**에서 읽는다.
  //  증상이었던 것: 재로그인이 파일만 바꾸고 tmux 전역 env 는 그대로라, 주소는 파일(새) ·
  //  토큰은 env(옛) 를 집어 «새 주소 + 옛 토큰» 으로 401. 형제 프록시(lively-mcp-gateway)의
  //  E11·E24·E25·E12 와 같은 짝을 여기서도 재다.
  //  관측점은 실제 상류 요청의 Authorization 헤더 — token() 을 테스트용으로 노출하지 않는다.
  {
    const seen = [];
    const srv = createServer((req, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization, conn: req.headers.connection });
      res.writeHead(200, { "content-type": "application/json" }); res.end("{}");
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${srv.address().port}`;
    const callApi = async () => { seen.length = 0; await makeCtx(process.cwd()).api("/api/ui/repos"); return seen[0]; };

    setGw(url);   // 주소는 항상 파일이 SoT — 아래 네 케이스가 전부 이 거치대로 온다는 것 자체가 짝 검증이다.

    // T1 — #3728 본체: 파일 토큰이 스테일 env 를 이긴다.
    setTok("tok-file"); process.env.LIVELY_TOKEN = "tok-env-stale";
    let g = await callApi();
    check("T1 #3728 — 파일 토큰이 스테일 LIVELY_TOKEN 을 이긴다(주소·토큰 한 출처)",
      g?.auth === "Bearer tok-file", `auth=${g?.auth} url=${g?.url}`);

    // T2 — #2234: 세션 MCP 토큰은 파일도 이긴다(홈이 공유인 박스의 귀속).
    process.env.LIVELY_MCP_TOKEN = "tok-session-owner";
    g = await callApi();
    check("T2 #2234 — 세션 MCP 토큰이 파일·스테일 env 를 모두 이긴다",
      g?.auth === "Bearer tok-session-owner", `auth=${g?.auth}`);

    // T3 — 세션 토큰이 없으면 종전대로 파일(구 게이트웨이·격리 박스·개인 노트북 무회귀).
    delete process.env.LIVELY_MCP_TOKEN;
    g = await callApi();
    check("T3 세션 토큰 부재 → 종전대로 파일 토큰", g?.auth === "Bearer tok-file", `auth=${g?.auth}`);

    // T4 — 토큰 파일이 없으면 env 로 떨어진다(프로비저닝·컨테이너 경로 보존).
    rmTok();
    g = await callApi();
    check("T4 토큰 파일 부재 → env 토큰으로 폴백", g?.auth === "Bearer tok-env-stale", `auth=${g?.auth}`);

    // T5 — 상류 연결 방식은 형제 프록시(lively-mcp-gateway E37~E39)와 같은 설정·같은 규칙을 따른다(판정을 두 곳에 둔다 — 갈리면 여기서 드러난다).
    //  env > ~/.lively/mcp-connection > fresh · 모르는 값은 fresh. fresh 는 connection: close, reuse 는 keep-alive.
    setTok("tok-file");
    const MODE_FILE = join(TMP_LIVELY, "mcp-connection");
    const conn = async ({ env, file }) => {
      if (env === undefined) delete process.env.LIVELY_MCP_CONNECTION; else process.env.LIVELY_MCP_CONNECTION = env;
      if (file === undefined) { try { unlinkSync(MODE_FILE); } catch { /* */ } } else writeFileSync(MODE_FILE, file);
      seen.length = 0; await makeCtx(process.cwd()).api("/api/ui/repos"); return seen[0]?.conn;
    };
    const got = [await conn({}), await conn({ file: "reuse\n" }), await conn({ env: "nonsense", file: "reuse\n" })];
    delete process.env.LIVELY_MCP_CONNECTION; try { unlinkSync(MODE_FILE); } catch { /* */ }
    check("T5 연결 방식 — 기본 close · 파일 reuse 면 close 아님 · env 가 파일을 이기고 모르는 값은 close",
      got.map((v) => v === "close").join(",") === "true,false,true", `got=${got}`);

    delete process.env.LIVELY_TOKEN;
    await new Promise((r) => srv.close(r));
  }

  // 16) 원격에 닿는 git 의 자격 배선 — 코어(repo-worktree-core netGit)가 준 env 가 자식 프로세스까지 실제로 건너가야 한다.
  //  여기서 env 가 떨어지면 «라이블리에 등록한 내 토큰으로 받기» 가 MCP 에서만 조용히 죽는다(코어 시험은 자기 sh 로 도니 못 잡는다).
  {
    const ctx = makeCtx(process.cwd());
    const probe = "process.stdout.write(JSON.stringify([process.env.LIVELY_T_PROBE ?? null, process.env.LIVELY_T_PARENT ?? null]))";
    process.env.LIVELY_T_PARENT = "from-parent";
    const withEnv = JSON.parse(ctx.sh(process.execPath, ["-e", probe], { env: { LIVELY_T_PROBE: "from-call" } }).stdout);
    check("T6 sh: 호출이 준 env 가 자식에게 건너간다", withEnv[0] === "from-call", JSON.stringify(withEnv));
    check("T6 sh: 그 호출에만 얹는다(상속 환경은 그대로)", withEnv[1] === "from-parent", JSON.stringify(withEnv));
    const without = JSON.parse(ctx.sh(process.execPath, ["-e", probe]).stdout);
    check("T6 sh: env 를 안 주면 종전대로(다음 호출에 새지 않는다)", without[0] === null && without[1] === "from-parent", JSON.stringify(without));
    delete process.env.LIVELY_T_PARENT;

    // noTty — 원격에 닿는 git 은 제어 터미널 없이 떠야 한다(ssh 가 터미널에 직접 묻고 멈추지 않게). POSIX 에서 «제어 터미널 없음» 은
    //  새 세션(setsid)이고, 그 자식은 제 프로세스 그룹의 리더다(pgid == pid). 터미널이 없는 CI 에서도 같은 값으로 잴 수 있다.
    if (process.platform !== "win32") {
      const leader = "const {execFileSync}=require('child_process');process.stdout.write(String(Number(execFileSync('ps',['-o','pgid=','-p',String(process.pid)],{encoding:'utf8'}).trim())===process.pid))";
      check("T6b sh: noTty 면 자식이 새 세션에서 뜬다(제어 터미널 없음)", ctx.sh(process.execPath, ["-e", leader], { noTty: true }).stdout === "true", "프로세스 그룹 리더가 아니다");
      check("T6b sh: noTty 를 안 주면 종전대로(이 프로세스의 세션 그대로)", ctx.sh(process.execPath, ["-e", leader]).stdout === "false", "새 세션에서 떴다");
      check("T6b sh: noTty 와 env 를 함께 줘도 둘 다 먹는다",
        ctx.sh(process.execPath, ["-e", "process.stdout.write(String(process.env.LIVELY_T_PROBE))"], { noTty: true, env: { LIVELY_T_PROBE: "both" } }).stdout === "both");
    }

    // 게이트웨이 오류는 상태코드를 싣는다 — 코어가 «없는 길(404 = 옛 게이트웨이)» 과 그 밖의 실패를 가른다. POST 몸통도 건너간다.
    const got = [];
    const srv = createServer((req, res) => {
      let body = ""; req.on("data", (d) => { body += d; });
      req.on("end", () => {
        got.push({ method: req.method, url: req.url, body });
        const st = req.url.endsWith("/missing") ? 404 : req.url.endsWith("/denied") ? 403 : 200;
        res.writeHead(st, { "content-type": "application/json" }); res.end("{}");
      });
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    setGw(`http://127.0.0.1:${srv.address().port}`); setTok("tok-file");
    const statusOf = async (path) => { try { await makeCtx(process.cwd()).api(path, { method: "POST", body: { repo: "r1" } }); return 200; } catch (e) { return e?.status ?? null; } };
    const sts = [await statusOf("/x/missing"), await statusOf("/x/denied"), await statusOf("/x/ok")];
    check("T7 api: 실패한 응답의 상태코드를 오류에 싣는다(404 · 403)", sts.join(",") === "404,403,200", `got=${sts}`);
    check("T7 api: POST 몸통이 그대로 건너간다", got.length === 3 && got.every((g) => g.method === "POST" && g.body === JSON.stringify({ repo: "r1" })), JSON.stringify(got[0]));
    await new Promise((r) => srv.close(r));
  }

  S.close();
  await S.done;
  console.error(`\n${fail ? "FAIL" : "PASS"} — ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("테스트 하네스 오류:", e); process.exit(1); });
