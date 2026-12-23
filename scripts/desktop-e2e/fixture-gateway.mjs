// 데스크톱 앱 e2e 의 시험용 게이트웨이 — 앱 · 라이블리 CLI · 화면이 이 PC 에서 실제로 부르는 만큼만 답한다.
//
//  무엇을 진짜로 주나
//   · /cli · /cli.ps1 · /cli/lively.mjs — **이 커밋의** 부트스트랩과 CLI(src/web.ts 의 같은 라우트 · 굽기는 src/bootstrap-asset.ts 의 그 함수를 묶어 쓴다).
//     앱의 «명령어 설치»(desktop/main/bootstrap.mjs runBootstrap)가 진짜로 받아 진짜로 돈다.
//   · /install — 키트 번들(kit/generator/build-context.mjs buildKitBundle). kit/cli/lively.test.mjs 의 픽스처와 같은 조립이다.
//   · /ui/ — 가져오기 화면(apps/builtin/connect/ui/app.ts)을 띄우고 스스로 누르는 시험 페이지(page.mjs). 앱이 이 출처를 워크스페이스로 본다.
//  무엇을 흉내 내나
//   · 화면이 묻는 /api/ui/* (AI 계정 · 서버 로그인 준비 · 시작 · 상태 …) — scripts/app-ai-login.test.mjs 의 가짜 응답과 같은 꼴.
//     Claude 서버 로그인은 «코드 붙여넣기» 걸음까지 간다(진짜 로그인은 하지 않는다).
//  노드(#6252) — 처음 설정의 «웹에서 이 컴퓨터 쓰기 켜기» 가 진짜로 끝나게 게이트웨이의 노드 길을 받는다:
//   · POST /api/ui/nodes(등록 → 노드 토큰) · …/rotate · GET /api/ui/nodes(목록)
//   · GET /api/ui/node-agent — **진짜 에이전트**: 이 커밋 소스(src/node/agent.ts)를 scripts/build-node-agent.mjs 와 같은 설정으로 묶은
//     agent.mjs + node_modules/node-pty(src/node/routes.ts 의 묶음과 같은 꼴). 데몬이 그것을 띄운다.
//   · /node/ws — 그 노드 토큰으로 붙는 에이전트를 받아 hello 를 적고 10초마다 ping(게이트웨이처럼 — 45초 조용하면 에이전트가 끊는다).
//   · (#6261) 웹에서 이 컴퓨터로 터미널 — nodeTerminal() 이 게이트웨이처럼 그 노드에 셸 세션을 만들고(req create) · 붙어서(open)
//     · 명령을 치고(ctl {t:"i"}) · 바이너리 채널 프레임으로 온 출력(tmux -CC 의 %output)에서 표지를 찾는다 → 닫고(close) 지운다(req kill).
//  기록 — 받은 요청 전부(requests) · 화면이 보낸 보고(reports) · 서버 로그인 시작(starts) · 노드 일(nodeEvents). 시험이 이걸로 단언한다.
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { WebSocketServer } from "ws";
import { WIN, writeTgz } from "../../kit/testlib/os-sandbox.mjs";

export const KIT_VERSION = "e2e-1";

/** 게이트웨이가 부트스트랩을 굽는 **그 함수**(src/bootstrap-asset.ts bootstrapBody)를 이 커밋 소스에서 그대로 꺼낸다 — 베껴 두면 굽는 규칙이 바뀌어도 시험은 옛 규칙으로 통과한다. */
async function realBootstrapBody(root, box) {
  const out = join(box, "bootstrap-asset.mjs");
  buildSync({ entryPoints: [join(root, "src", "bootstrap-asset.ts")], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent" });
  return (await import(pathToFileURL(out).href)).bootstrapBody;
}

async function kitBundle(root, box) {
  const { buildKitBundle } = await import(pathToFileURL(join(root, "kit", "generator", "build-context.mjs")).href);
  const stage = mkdtempSync(join(box, "stage-"));
  buildKitBundle(stage, { orgName: "시험조직", orgLabel: "e2e", harness: "claude" });
  const lv = join(stage, ".lively");
  mkdirSync(lv, { recursive: true });
  writeFileSync(join(lv, "hooks-config.json"), JSON.stringify({ hooks: {} }, null, 2));
  writeFileSync(join(lv, "mcp-servers.json"), JSON.stringify({ servers: [] }, null, 2));
  writeFileSync(join(lv, "auto-approve.json"), JSON.stringify({ allow: [] }, null, 2));
  writeFileSync(join(lv, "work-roots"), "# e2e\n");
  writeFileSync(join(lv, "kit-version"), KIT_VERSION + "\n");
  const tgz = join(box, "bundle.tgz");
  if (WIN) writeTgz(stage, tgz);   // 윈도우 tar.exe 는 묶다가 죽는다(os-sandbox.mjs writeTgz 머리말)
  else execFileSync("tar", ["-czf", tgz, "-C", stage, "."], { stdio: "ignore" });
  return readFileSync(tgz);
}

//  scripts/build-node-agent.mjs 의 banner 와 같은 글 — ESM 묶음 안의 CJS 의존(pg 등)이 require · __dirname 을 쓴다.
const AGENT_BANNER = "import{createRequire as __cr}from'node:module';import{fileURLToPath as __f}from'node:url';import{dirname as __d}from'node:path';const require=__cr(import.meta.url);const __filename=__f(import.meta.url);const __dirname=__d(__filename);";
/** (#6252) 노드 에이전트 묶음 — 게이트웨이 /api/ui/node-agent 와 같은 꼴(agent.mjs + node_modules/node-pty). dist 빌드(tsc) 없이 소스에서 바로 묶는다. */
function nodeAgentBundle(root, box) {
  //  실제 빌드(scripts/build-node-agent.mjs)와 묶는 법이 갈리면 시험은 나가는 것과 다른 것을 묶고도 초록이다 — 갈렸으면 여기서 멈춘다.
  const real = readFileSync(join(root, "scripts", "build-node-agent.mjs"), "utf8");
  if (!real.includes(AGENT_BANNER) || !/external:\s*\["node-pty"\]/.test(real)) {
    throw new Error("scripts/build-node-agent.mjs 의 banner · external 이 시험용 묶음(fixture-gateway.mjs nodeAgentBundle)과 다르다 — 둘을 맞춰라");
  }
  const stage = mkdtempSync(join(box, "agent-"));
  buildSync({
    entryPoints: [join(root, "src", "node", "agent.ts")], bundle: true, platform: "node", format: "esm", target: "node20",
    outfile: join(stage, "agent.mjs"), external: ["node-pty"], banner: { js: AGENT_BANNER }, logLevel: "silent",
  });
  cpSync(join(root, "node_modules", "node-pty"), join(stage, "node_modules", "node-pty"), { recursive: true });
  const tgz = join(box, "node-agent.tgz");
  if (WIN) writeTgz(stage, tgz);
  else execFileSync("tar", ["-czf", tgz, "-C", stage, "."], { stdio: "ignore" });
  return readFileSync(tgz);
}

/**
 * (#6261, 순수) tmux 제어 모드(-CC) 출력 → 판이 낸 바이트. `%output %<판> <글>` 의 글만 모아 8진 탈출(\ooo)을 푼다.
 *  판의 출력은 알림 경계에서 쪼개질 수 있어(src/terminal/terminal-pty.ts 머리말) 줄마다 풀어 이어 붙인 뒤 찾는다.
 *  psmux(윈도우)도 같은 제어 모드 꼴로 낸다. 줄 끝이 아직 안 온 꼬리는 다음 조각과 이어서 읽도록 rest 로 돌려준다.
 */
export function controlModeOutput(text) {
  const lines = String(text).split("\n");
  const rest = lines.pop() ?? "";
  const chunks = [];
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "");
    const m = /^%(?:extended-)?output %\d+ (?:\d+ : )?(.*)$/.exec(line.replace(/^\x1bP1000p/, ""));
    if (!m) continue;
    //  tmux 는 32 미만 글자와 백슬래시를 8진(\ooo · 백슬래시는 \134)으로만 탈출시킨다 — 한 번에 푼다(두 번 풀면 «\\» 가 하나로 준다).
    chunks.push(m[1].replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))));
  }
  return { out: chunks.join(""), rest };
}

/**
 * @param {{ root:string, box:string, token:string, page:{ html:string, css:string[] }, nodeAgent?:boolean }} o
 * @returns {Promise<{ url:string, cloudUrl:string, close:()=>Promise<void>, openGate:(name:string)=>void, requests:object[], reports:object[], starts:object[], nodeEvents:object[], nodeTerminal:(o:{lines:string[],expect:string,timeoutMs?:number})=>Promise<object> }>}
 */
export async function startFixtureGateway({ root, box, token, page, nodeAgent = false }) {
  const bundle = await kitBundle(root, box);
  const agentTgz = nodeAgent ? nodeAgentBundle(root, box) : null;
  const nodes = new Map();          // 노드 id → 노드 토큰(등록 · 회전이 준 것)
  const nodeEvents = [];            // register · rotate · bundle · ws-open · hello · ws-close · ws-denied
  const nodeToken = () => `lvk_node_e2e_${randomBytes(16).toString("hex")}`;
  const bootstrapBody = await realBootstrapBody(root, box);
  const kitCli = join(root, "kit", "cli");
  const css = new Map(page.css.map((f) => [basename(f), f]));
  const requests = [], reports = [], starts = [];
  const gates = new Set();
  let localMode = null;
  let url = "";

  const json = (res, status, o) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(o));
  const text = (res, status, body, type = "text/plain; charset=utf-8") => res.writeHead(status, { "content-type": type, "cache-control": "no-store" }).end(body);
  const readBody = (req) => new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { resolve({}); } });
    req.on("error", () => resolve({}));
  });

  const server = createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://x");
    const p = u.pathname;
    const ua = String(req.headers["user-agent"] || "");
    const fromPage = /Electron/.test(ua);   // 앱 창의 화면(렌더러). 메인 · CLI 의 fetch 는 node 다
    const authed = String(req.headers.authorization || "") === `Bearer ${token}`;
    const rec = { t: Date.now(), method: req.method, path: p, from: fromPage ? "page" : (/node|undici/i.test(ua) ? "node" : ua.slice(0, 40)), status: 0 };
    requests.push(rec);
    const send = (status, fn) => { rec.status = status; fn(); };

    // ── 무인증 — 부트스트랩 · CLI · 시험 페이지(토큰을 얻기 전에 도는 자리 · /ui 정적 자산과 같은 성격) ──
    if (p === "/cli") return send(200, () => text(res, 200, bootstrapBody(readFileSync(join(kitCli, "bootstrap.sh"), "utf8"), url)));
    if (p === "/cli.ps1") return send(200, () => text(res, 200, bootstrapBody(readFileSync(join(kitCli, "bootstrap.ps1"), "utf8"), url)));
    if (p === "/cli/lively.mjs") return send(200, () => text(res, 200, readFileSync(join(kitCli, "lively.mjs"), "utf8")));
    if (p === "/ui" || p === "/ui/") return send(200, () => text(res, 200, page.html, "text/html; charset=utf-8"));
    if (p.startsWith("/ui/") && css.has(basename(p))) return send(200, () => text(res, 200, readFileSync(css.get(basename(p)), "utf8"), "text/css; charset=utf-8"));
    //  (#6250) 문 — 화면이 걸음 앞에서 기다린다. 시험이 PC 를 바꾼 뒤 openGate(이름)로 연다.
    if (p === "/e2e/gate") return send(200, () => json(res, 200, { open: gates.has(String(u.searchParams.get("name") || "")) }));
    if (p === "/e2e/report" && req.method === "POST") {
      const body = await readBody(req);
      reports.push({ t: Date.now(), ...body });
      return send(204, () => res.writeHead(204).end());
    }
    if (!authed) return send(401, () => res.writeHead(401).end());

    // ── CLI — 로그인 확인 · 키트 설치(kit/cli/lively.test.mjs 픽스처와 같은 답) ──
    if (p === "/install") return send(200, () => res.writeHead(200, { "content-type": "application/gzip" }).end(bundle));
    if (p === "/api/ui/org/runtime-config") return send(200, () => json(res, 200, { hooks: { self_update: false }, auto_approve: [], kit_version: KIT_VERSION }));
    if (p === "/api/ui/me/profile") return send(200, () => json(res, 200, { id: "e2e", display_name: "시험", email: "e2e@example.test" }));
    if (p === "/api/ui/org/preview") return send(200, () => json(res, 200, { context: "# e2e\n" }));
    if (p === "/api/ui/org/runner/assets") return send(200, () => json(res, 200, { assets: [] }));
    if (p === "/api/ui/me/local-mode") {
      if (req.method === "POST") { const b = await readBody(req); localMode = { mode: b.mode, updated_at: new Date().toISOString() }; }
      return send(200, () => json(res, 200, { preference: localMode }));
    }

    // ── 노드(#6252) — 등록 · 회전 · 목록 · 에이전트 묶음(src/node/routes.ts 와 같은 꼴) ──
    if (p === "/api/ui/nodes" && req.method === "POST") {
      const b = await readBody(req);
      const id = String(b.id || "");
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(id)) return send(400, () => json(res, 400, { error: "노드 id 가 올바르지 않습니다" }));
      if (nodes.has(id)) return send(409, () => json(res, 409, { error: "이미 있는 노드입니다" }));
      const tok = nodeToken();
      nodes.set(id, tok);
      nodeEvents.push({ t: Date.now(), kind: "register", id, name: String(b.name || "") });
      return send(200, () => json(res, 200, { id, token: tok }));
    }
    const rot = /^\/api\/ui\/nodes\/([^/]+)\/rotate$/.exec(p);
    if (rot && req.method === "POST") {
      const id = decodeURIComponent(rot[1]);
      if (!nodes.has(id)) return send(404, () => json(res, 404, { error: "없는 노드입니다" }));
      const tok = nodeToken();
      nodes.set(id, tok);
      nodeEvents.push({ t: Date.now(), kind: "rotate", id });
      return send(200, () => json(res, 200, { id, token: tok }));
    }
    if (p === "/api/ui/nodes" && req.method === "GET") {
      return send(200, () => json(res, 200, { nodes: [...nodes.keys()].map((id) => ({ id, owner: "e2e", connected: connected.has(id) })) }));
    }
    if (p === "/api/ui/node-agent" && agentTgz) {
      nodeEvents.push({ t: Date.now(), kind: "bundle", bytes: agentTgz.length });
      return send(200, () => res.writeHead(200, { "content-type": "application/gzip", "content-disposition": 'attachment; filename="node-agent.tgz"' }).end(agentTgz));
    }

    // ── 화면 — 가져오기의 AI 칸(scripts/app-ai-login.test.mjs 의 가짜 응답과 같은 꼴) ──
    if (p === "/api/ui/me/ai-accounts") return send(200, () => json(res, 200, { accounts: [
      { key: "claude", label: "Claude Code", scope: "member", installed: true, loggedIn: false, how: "file" },
      { key: "codex", label: "Codex", scope: "member", installed: true, loggedIn: false, how: "file" },
    ] }));
    if (p === "/api/ui/me/ai-login/prepare") return send(200, () => json(res, 200, { ok: true, state: "none" }));
    if (p === "/api/ui/me/ai-login/start" && req.method === "POST") {
      const b = await readBody(req);
      starts.push({ t: Date.now(), harness: String(b.harness || "") });
      return send(200, () => json(res, 200, { ok: true }));
    }
    if (p === "/api/ui/me/ai-login/state") {
      const h = u.searchParams.get("harness");
      return send(200, () => json(res, 200, h === "claude"
        ? { loggedIn: false, url: "https://claude.ai/oauth/authorize?code=true", needsPaste: true, step: "paste-code" }
        : { loggedIn: false, step: "none" }));
    }
    if (p === "/api/ui/me/headless") return send(200, () => json(res, 200, { needed: false, harnesses: [] }));
    if (p === "/api/ui/org/connect-status") return send(200, () => json(res, 200, { prereq: { vault_ready: true, callback_url: null }, can_collect: true, gateway_url: null, apps: [] }));
    if (p === "/api/ui/repos") return send(200, () => json(res, 200, { repos: [] }));
    if (p === "/api/ui/me/welcome") return send(200, () => json(res, 200, { done: false, progress: null }));

    //  그 밖 — 화면이 묻는 것은 «됐다» 로 답하고(가짜 응답과 같은 기본값), 앱 메인 · CLI 가 묻는 것은 404(없는 기능으로 다루게).
    //  어느 쪽이든 requests 에 남는다 — 시험이 실패하면 무엇을 물었는지부터 본다.
    if (fromPage) { rec.fallback = true; return send(200, () => json(res, 200, { ok: true })); }
    return send(404, () => res.writeHead(404).end());
  });

  //  계정 서버 자리(LIVELY_CLOUD_URL) — 아무것도 답하지 않는다(404). **게이트웨이와 출처가 달라야 한다**: 앱은 계정 서버 출처의
  //   페이지에 «이 컴퓨터» 다리를 주지 않는다(computer-bridge.computerSenderOk). 무엇을 물었는지는 requests 에 cloud 로 남는다.
  const cloud = createServer((req, res) => {
    requests.push({ t: Date.now(), method: req.method, path: new URL(req.url || "/", "http://x").pathname, from: "cloud", status: 404 });
    res.writeHead(404).end();
  });

  //  (#6252) /node/ws — 등록이 준 노드 토큰으로 붙는 에이전트만 받는다(게이트웨이 registry 의 authNodeToken 과 같은 문).
  const connected = new Set();
  const agents = new Map();   // (#6261) 노드 id → { ws, pending: 요청 id → 답 받는 손, chans: 채널 번호 → { data, opened, failed } }
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const pathOnly = new URL(req.url || "/", "http://x").pathname;
    const auth = String(req.headers.authorization || "");
    const tok = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const id = [...nodes].find(([, t]) => t === tok)?.[0] || null;
    requests.push({ t: Date.now(), method: "UPGRADE", path: pathOnly, from: "node-agent", status: id && pathOnly === "/node/ws" ? 101 : 401 });
    if (pathOnly !== "/node/ws" || !id) { nodeEvents.push({ t: Date.now(), kind: "ws-denied", path: pathOnly }); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      connected.add(id);
      const agent = { ws, pending: new Map(), chans: new Map() };
      agents.set(id, agent);
      nodeEvents.push({ t: Date.now(), kind: "ws-open", id });
      const ping = setInterval(() => { try { ws.ping(); } catch { /* 닫혔다 */ } }, 10_000);
      ws.on("message", (raw, isBinary) => {
        if (isBinary) {   // 채널 프레임 [1B kind=0x01][4B BE chan][payload] — src/node/protocol.ts decodeChanFrame
          const b = Buffer.from(raw);
          if (b.length >= 5 && b[0] === 0x01) agent.chans.get(b.readUInt32BE(1))?.data(b.subarray(5));
          return;
        }
        let m = null;
        try { m = JSON.parse(String(raw)); } catch { return; }
        if (m && m.t === "hello") {
          nodeEvents.push({ t: Date.now(), kind: "hello", id, node: m.node, platform: m.platform, ver: m.ver,
            caps: Array.isArray(m.caps) ? m.caps.length : 0, harnesses: Array.isArray(m.harnesses) ? m.harnesses : null });
        } else if (m && m.t === "res") {
          const answer = agent.pending.get(m.id);
          if (answer) { agent.pending.delete(m.id); answer(m); }
        } else if (m && (m.t === "opened" || m.t === "openfail")) {
          const c = agent.chans.get(m.chan);
          if (c) (m.t === "opened" ? c.opened : c.failed)(m);
        }
      });
      ws.on("close", () => {
        clearInterval(ping); connected.delete(id); if (agents.get(id) === agent) agents.delete(id);
        for (const answer of agent.pending.values()) answer({ ok: false, error: "노드 연결이 끊겼다" });
        agent.pending.clear();
        //  (#6261) 열린 채널도 곧바로 끝낸다 — 안 그러면 터미널 왕복이 제한 시간을 다 기다린다(fixture-terminal.test.mjs T3).
        for (const c of agent.chans.values()) c.failed({ code: "ws-closed", reason: "노드 연결이 끊겼다" });
        agent.chans.clear();
        nodeEvents.push({ t: Date.now(), kind: "ws-close", id });
      });
      ws.on("error", () => { /* close 가 뒤따른다 */ });
    });
  });

  /**
   * (#6261) 웹에서 이 컴퓨터로 터미널 — 게이트웨이(src/terminal/routes.ts 의 노드 세션 만들기 · 붙기)처럼:
   *  ① req create(셸 · 공유 작업 폴더) ② open(채널) ③ ctl {t:"r"} 크기 · {t:"i"} 명령 한 줄씩 ④ 출력에서 expect 를 찾는다
   *  ⑤ 못 찾으면 화면을 떠서(ctl {t:"cap"}) 꼬리를 남긴다 ⑥ close · req kill.
   *  expect 는 셸이 계산해야 나오는 글이어야 한다 — 친 명령이 그대로 메아리친 것과 가르려고.
   * @returns {Promise<{ ok:boolean, step:string, session?:string, ms:Record<string,number>, killed?:boolean, bytes:number, tail:string, error?:string }>}
   */
  async function nodeTerminal({ lines, expect, timeoutMs = 60_000 }) {
    const t0 = Date.now(), ms = {};
    const mark = (k) => { ms[k] = Date.now() - t0; nodeEvents.push({ t: Date.now(), kind: `term-${k}`, ms: ms[k] }); };
    const entry = [...agents.entries()][0];
    if (!entry) return { ok: false, step: "no-agent", ms, bytes: 0, tail: "" };
    const [, a] = entry;
    let rid = 1000;
    const request = (op, args, waitMs = 30_000) => new Promise((resolve) => {
      //  닫힌 연결로 보내면 ws 는 던지지 않고 조용히 버린다 — 그러면 답을 waitMs 내내 기다린다. 먼저 본다.
      if (a.ws.readyState !== a.ws.OPEN) { resolve({ ok: false, error: "노드 연결이 끊겼다" }); return; }
      const id = ++rid;
      const timer = setTimeout(() => { if (a.pending.delete(id)) resolve({ ok: false, error: `${op} 답 없음(${waitMs}ms)` }); }, waitMs);
      a.pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
      try { a.ws.send(JSON.stringify({ t: "req", id, op, args })); } catch (e) { a.pending.delete(id); clearTimeout(timer); resolve({ ok: false, error: String(e?.message || e) }); }
    });
    //  게이트웨이는 세션 id · 훅 · MCP 토큰을 먼저 구워 실어 보낸다(routes.ts withPreissuedIdentity) — 셸 판엔 쓰이지 않아 여기선 뺀다.
    //   그러니 이 왕복은 «노드가 셸 판을 띄워 붙이고 입출력을 나른다» 를 본다(훅 · MCP 배선은 보지 않는다).
    const user = { userId: "e2e" };
    const made = await request("create", { user, input: { kind: "human", label: "e2e-terminal", rootKey: "shared", subpath: "", harness: "shell",
      flags: {}, autoApprove: false, invites: [], hostProfile: false } });
    if (!made.ok || !made.data?.id) return { ok: false, step: "create", ms, bytes: 0, tail: "", error: made.error || JSON.stringify(made.data).slice(0, 300) };
    const session = String(made.data.id);
    mark("created");
    const CHAN = 1;
    //  프레임마다 따로 글로 바꾸면 프레임 경계에서 쪼개진 여러 바이트 글자(한글 등)가 깨진다 — 바이트를 이어 받는 풀개를 쓴다.
    const utf8 = new StringDecoder("utf8");
    //  판정은 풀어 낸 출력(out)으로만 한다 — 날 바이트(%begin…%end 응답 등)는 사람이 보는 화면이 아니다. 날 바이트는 수 · 진단 꼬리용.
    //  settled — 판정이 난 뒤(찾음 · 시간 초과 · 열기 실패 · 끊김)엔 더 찾지 않는다. 시간 초과 뒤 진단으로 뜬 화면(cap)에 표지가 보여도
    //   통과로 뒤집히면, 출력 중계가 고장 나도 화면 뜨기만 되면 초록이 된다(격리 리뷰 지적 · fixture-terminal.test.mjs T2).
    const RAW_KEEP = 64 * 1024;
    let raw = Buffer.alloc(0), bytes = 0, carry = "", out = "", found = false, firstOut = false, settled = false;
    const inputTimers = [];
    const done = new Promise((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), timeoutMs);
      a.chans.set(CHAN, {
        data: (buf) => {
          bytes += buf.length;
          raw = Buffer.concat([raw, buf]);
          if (raw.length > RAW_KEEP) raw = raw.subarray(raw.length - RAW_KEEP);
          if (!firstOut) { firstOut = true; mark("first-output"); }
          const r = controlModeOutput(carry + utf8.write(buf));
          carry = r.rest; out += r.out;
          if (out.length > RAW_KEEP) out = out.slice(-RAW_KEEP);
          //  새로 붙은 꼬리만 본다(쪼개져 온 표지를 잇느라 표지 길이만큼 앞을 겹친다).
          if (!settled && out.slice(-(r.out.length + expect.length)).includes(expect)) { found = true; settled = true; clearTimeout(timer); mark("found"); resolve("found"); }
        },
        opened: () => {
          mark("opened");
          const ctl = (m) => a.ws.send(JSON.stringify({ t: "ctl", chan: CHAN, m }));
          ctl({ t: "r", c: 120, r: 32 });
          lines.forEach((line, i) => inputTimers.push(setTimeout(() => { try { ctl({ t: "i", d: `${line}\r` }); } catch { /* 닫혔다 */ } }, 800 + i * 700)));
        },
        failed: (m) => { clearTimeout(timer); resolve(m.code === "ws-closed" ? "ws-closed" : `openfail:${m.code}:${m.reason}`); },
      });
      try { a.ws.send(JSON.stringify({ t: "open", chan: CHAN, session })); }
      catch (e) { clearTimeout(timer); resolve(`send-failed:${e?.message || e}`); }
    });
    const how = await done;
    settled = true;
    for (const t of inputTimers) clearTimeout(t);
    if (!found && how === "timeout" && a.ws.readyState === a.ws.OPEN) {   // 화면을 떠서 무엇이 떠 있었는지 남긴다(판정이 아니라 진단 — settled 뒤라 표지를 찾지 않는다)
      try { a.ws.send(JSON.stringify({ t: "ctl", chan: CHAN, m: { t: "cap", n: 30 } })); } catch { /* 닫혔다 */ }
      await new Promise((r) => setTimeout(r, 2500));
    }
    try { a.ws.send(JSON.stringify({ t: "close", chan: CHAN })); } catch { /* 닫혔다 */ }
    a.chans.delete(CHAN);
    const killed = await request("kill", { user, id: session }, 20_000);
    mark("killed");
    const tailOf = (s) => s.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "·").slice(-700);
    return { ok: found, step: found ? "found" : how, session, ms, killed: killed.ok === true, bytes,
      tail: tailOf(out || raw.toString("utf8")), error: killed.ok ? undefined : killed.error };
  }

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  await new Promise((r) => cloud.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}`;
  const close1 = (s) => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()); });
  return {
    url, cloudUrl: `http://localhost:${cloud.address().port}`, requests, reports, starts, nodeEvents, nodeTerminal,
    openGate: (name) => { gates.add(String(name)); },
    close: async () => { for (const c of wss.clients) { try { c.terminate(); } catch { /* */ } } wss.close(); await close1(server); await close1(cloud); },
  };
}
