// 데스크톱 앱 e2e 의 시험용 게이트웨이 — 앱 · 라이블리 CLI · 화면이 이 PC 에서 실제로 부르는 만큼만 답한다.
//
//  무엇을 진짜로 주나
//   · /cli · /cli.ps1 · /cli/lively.mjs — **이 커밋의** 부트스트랩과 CLI(src/web.ts 의 같은 라우트 · 굽기는 src/bootstrap-asset.ts 의 그 함수를 묶어 쓴다).
//     앱의 «명령어 설치»(desktop/main/bootstrap.mjs runBootstrap)가 진짜로 받아 진짜로 돈다.
//   · /install — 키트 번들(kit/generator/build-context.mjs buildKitBundle). kit/cli/lively.test.mjs 의 픽스처와 같은 조립이다.
//   · /ui/ — 가져오기 화면(web/v2/connect-hub.ts)을 띄우고 스스로 누르는 시험 페이지(page.mjs). 앱이 이 출처를 워크스페이스로 본다.
//  무엇을 흉내 내나
//   · 화면이 묻는 /api/ui/* (AI 계정 · 서버 로그인 준비 · 시작 · 상태 …) — scripts/app-ai-login.test.mjs 의 가짜 응답과 같은 꼴.
//     Claude 서버 로그인은 «코드 붙여넣기» 걸음까지 간다(진짜 로그인은 하지 않는다).
//  기록 — 받은 요청 전부(requests) · 화면이 보낸 보고(reports) · 서버 로그인 시작(starts). 시험이 이걸로 단언한다.
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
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

/**
 * @param {{ root:string, box:string, token:string, page:{ html:string, css:string[] } }} o
 * @returns {Promise<{ url:string, cloudUrl:string, close:()=>Promise<void>, openGate:(name:string)=>void, requests:object[], reports:object[], starts:object[] }>}
 */
export async function startFixtureGateway({ root, box, token, page }) {
  const bundle = await kitBundle(root, box);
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

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  await new Promise((r) => cloud.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}`;
  const close1 = (s) => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()); });
  return {
    url, cloudUrl: `http://localhost:${cloud.address().port}`, requests, reports, starts,
    openGate: (name) => { gates.add(String(name)); },
    close: async () => { await close1(server); await close1(cloud); },
  };
}
