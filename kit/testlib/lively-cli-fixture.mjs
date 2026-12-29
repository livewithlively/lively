// CLI 종단 시험에서 함께 쓰는 가짜 게이트웨이, 설치 번들과 사용자 환경.
import { createServer } from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { buildKitBundle } from "../generator/build-context.mjs";
import { WIN, pathWith, sandboxEnv, writeStubBin, writeTgz } from "./os-sandbox.mjs";

export const CLI = fileURLToPath(new URL("../cli/lively.mjs", import.meta.url));
const pExecFile = promisify(execFile);

export const TOKEN = "lvk_test_0123456789abcdef";
export const BAD_TOKEN = "lvk_wrong";
// #916 — '스코프를 넓히려는 재로그인' 을 모델링하려면 **유효한 토큰이 둘** 있어야 한다. 옛 토큰은 회수된 게
//  아니라 스코프만 좁다 → 게이트웨이는 둘 다 받는다. (옛 토큰이 401 이면 버그가 시끄럽게 죽어서 안 숨는다 —
//  #916 이 무서운 이유가 바로 옛 토큰이 **유효한 채로** 조용히 쓰이는 것이다.)
export const OLD_TOKEN = "lvk_test_old_narrow_scope";
const VALID_TOKENS = new Set([TOKEN, OLD_TOKEN]);

export async function createLivelyCliFixture() {
  const BOX = mkdtempSync(join(tmpdir(), "lively-cli-test-"));
  const cleanup = () => { try { rmSync(BOX, { recursive: true, force: true }); } catch { /* */ } };

  // ── 번들 — 게이트웨이(buildInstallBundle)가 하는 일 그대로: kit 조립 + .lively 런타임자산 + 버전 스탬프. ──
  function makeBundle(version, { corrupt = false, mcpServers = [] } = {}) {
    const stage = mkdtempSync(join(BOX, "stage-"));
    buildKitBundle(stage, { orgName: "테스트조직", orgLabel: "test", harness: "claude" });
    const lv = join(stage, ".lively");
    mkdirSync(lv, { recursive: true });
    writeFileSync(join(lv, "hooks-config.json"), JSON.stringify({ hooks: {} }, null, 2));
    writeFileSync(join(lv, "mcp-servers.json"), JSON.stringify({ servers: mcpServers }, null, 2));
    writeFileSync(join(lv, "auto-approve.json"), JSON.stringify({ allow: ["mcp__lively__knowledge_get"] }, null, 2));
    writeFileSync(join(lv, "work-roots"), "# hdr\n");
    writeFileSync(join(lv, "kit-version"), version + "\n");
    if (corrupt) writeFileSync(join(stage, ".claude", "hooks", "session-preload.mjs"), "export const x = (((;\n");
    const tgz = join(BOX, `bundle-${version}.tgz`);
    if (WIN) writeTgz(stage, tgz);   // 윈도우는 tar.exe 로 묶지 않는다 — os-sandbox.mjs writeTgz 주석
    else execFileSync("tar", ["-czf", tgz, "-C", stage, "."], { stdio: "ignore" });
    return readFileSync(tgz);
  }

  // ── 픽스처 게이트웨이 ─────────────────────────────────────────────────────────
  const serving = { version: "v-aaa", body: null, installHits: 0, selfUpdate: true, localMode: null, localModeStatus: 200, localModeQueries: [] };
  const server = createServer((req, res) => {
    const path = (req.url || "").split("?")[0];
    const auth = String(req.headers.authorization || "");
    // /cli* 는 무인증(부트스트랩 — 토큰을 얻기 전에 실행되는 유일한 지점). 나머지는 bearer 필수.
    if (!path.startsWith("/cli")) {
      if (!VALID_TOKENS.has(auth.replace(/^Bearer /, ""))) { res.writeHead(401).end(); return; }
    }
    if (path === "/install") {
      serving.installHits++;
      res.writeHead(200, { "content-type": "application/gzip" }).end(serving.body);
    } else if (path === "/api/ui/org/runtime-config") {
      res.writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ hooks: { self_update: serving.selfUpdate }, auto_approve: [], kit_version: serving.version }));
    } else if (path === "/api/ui/me/profile") {
      res.writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ id: "tester", display_name: "테스터", email: "t@example.com" }));
    } else if (path === "/api/ui/org/preview") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ context: "# 테스트 컨텍스트\n" }));
    } else if (path === "/api/ui/org/runner/assets") {
      // #5013 — 설치가 대화 시작 훅을 기다리지 않고 조직 스킬을 미리 받는지(③)를 보려고 스킬 하나를 내준다.
      serving.assetHits = (serving.assetHits || 0) + 1;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ assets: [
        { id: "org-preload-skill", kind: "skill", description: "설치 직후 미리 받는 스킬", body: "# 미리 받기\n", content_hash: "h-preload-1", frontmatter: {} },
      ] }));
    } else if (path === "/api/ui/me/local-mode") {
      serving.localModeQueries.push(req.url || "");
      if (serving.localModeStatus !== 200) { res.writeHead(serving.localModeStatus).end(); return; }
      if (req.method === "POST") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* 잘못된 body 는 아래 null */ }
          serving.localMode = { mode: body.mode, updated_at: new Date().toISOString() };
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ preference: serving.localMode }));
        });
      } else {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ preference: serving.localMode }));
      }
    } else if (path === "/cli/lively.mjs") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(readFileSync(CLI, "utf8"));
    } else if (path === "/api/ui/me/welcome" && serving.welcome) {
      //  #6220 ㉒ — 옛 온보딩 진행(aiHarness 가 적힌 것). 설치가 이걸 묻는지 · 그 AI 를 까는지 본다.
      serving.welcomeHits = (serving.welcomeHits || 0) + 1;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(serving.welcome));
    } else {
      res.writeHead(404).end();
    }
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  } catch (error) {
    cleanup();
    throw error;
  }
  const GW = `http://127.0.0.1:${server.address().port}`;

  // ── 샌드박스 HOME + 스텁 claude ───────────────────────────────────────────────
  // 스텁 claude 는 자기 argv 를 로그에 적는다 → CLI 가 **정확히 어떤 인자로** MCP 를 등록하는지 검증한다.
  //  (이 CLI 의 존재 이유가 MCP 재등록이므로, 여기서 인자가 틀리면 프로젝트 전체가 무의미하다.)
  function newHome(name) {
    const home = join(BOX, name);
    mkdirSync(join(home, ".claude"), { recursive: true });
    const bin = join(home, "stub-bin");
    mkdirSync(bin, { recursive: true });
    const log = join(home, "claude-argv.log");
    // 스텁 본문은 JS 한 벌 — sh 로 쓰면 윈도우에서 실행조차 안 돼 가로채기가 조용히 실패한다(#1510).
    writeStubBin(bin, "claude", [
      'import { appendFileSync, readFileSync } from "node:fs";',
      `const LOG = ${JSON.stringify(log)};`,
      "const a = process.argv.slice(2);",
      'appendFileSync(LOG, a.join(" ") + "\\n");',
      // #1593 — 받은 HOME 을 따로 남긴다. **등록 대상 파일을 고르는 건 argv 가 아니라 이 값**이라,
      //  샌드박스가 라이브 홈을 건드리는지는 오직 이걸로만 판별된다(⑰-c 가 이 로그를 본다).
      'appendFileSync(LOG + ".home", (process.env.HOME || process.env.USERPROFILE || "") + "\\n");',
      // #1541 — **어느 config dir 을 겨냥했나**. 등록 위치는 argv 가 아니라 이 env 가 정한다(claude --scope user 규약).
      //  '기본 위치' 겨냥은 이 변수가 **없어야** 한다 — 빈 문자열이면 claude 가 '설정됨' 으로 읽는다.
      'appendFileSync(LOG + ".ccd", (Object.prototype.hasOwnProperty.call(process.env, "CLAUDE_CONFIG_DIR") ? "[" + process.env.CLAUDE_CONFIG_DIR + "]" : "(unset)") + "\\n");',
      'const logged = (re) => { try { return re.test(readFileSync(LOG, "utf8")); } catch { return false; } };',
      // `claude mcp list` 는 등록된 걸 되돌려준다(구 status 판정 경로 — 남겨둔다).
      'if (a[0] === "mcp" && a[1] === "list") {',
      `  if (logged(/mcp add .*lively /)) console.log(${JSON.stringify(`lively: ${GW}/mcp (HTTP)`)});`,
      "  process.exit(0);",
      "}",
      // `claude mcp get <name>` — #1431 부터 status/doctor 가 **이걸** 쓴다(우리 서버 하나만 헬스체크).
      //  실물 형식을 그대로 흉내낸다: 등록됐으면 Scope:/Status: 두 줄, 아니면 rc=1 + "No MCP server named".
      'if (a[0] === "mcp" && a[1] === "get") {',
      '  if (logged(new RegExp("mcp add .*" + a[2] + " "))) {',
      '    console.log("Scope: User config (available in all your projects)");',
      '    console.log("Status: ✔ Connected");',
      "    process.exit(0);",
      "  }",
      '  console.error(`No MCP server named "${a[2]}".`);',
      "  process.exit(1);",
      "}",
      "process.exit(0);",
    ].join("\n"));
    return {
      home, bin, log,
      argv: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []),
      homes: () => (existsSync(log + ".home") ? readFileSync(log + ".home", "utf8").trim().split("\n").filter(Boolean) : []),
      ccds: () => (existsSync(log + ".ccd") ? readFileSync(log + ".ccd", "utf8").trim().split("\n").filter(Boolean) : []),
    };
  }

  // 일반 홈과 키트 홈을 함께 격리한다. sandboxEnv 는 상속한 세션 신원과 게이트웨이 주소도 비운다.
  async function lively(h, args, { env = {}, expectFail = false } = {}) {
    try {
      const r = await pExecFile(process.execPath, [CLI, ...args], {
        env: {
          ...process.env, ...sandboxEnv({ home: h.home }),
          LIVELY_HOME: h.home,
          CLAUDE_CONFIG_DIR: join(h.home, ".claude"),
          PATH: pathWith(h.bin),
          ...env,
        },
        timeout: 60000,
      });
      if (expectFail) throw new Error("성공했지만 실패를 기대했음");
      return { code: 0, out: r.stdout, err: r.stderr };
    } catch (e) {
      if (!expectFail && typeof e.code === "undefined") throw e;
      return { code: e.code ?? 1, out: e.stdout ?? "", err: e.stderr ?? String(e.message) };
    }
  }

  return {
    BOX, GW, makeBundle, newHome, lively, serving,
    close() {
      server.close();
      cleanup();
    },
  };
}
