#!/usr/bin/env node
// lively CLI (#864) e2e — **진짜 번들 + 픽스처 게이트웨이 + 스텁 claude** 로 login→install→status→uninstall 을 통째로 돈다.
//  실제 ~/.lively·~/.claude 는 안 건드린다(LIVELY_HOME/CLAUDE_CONFIG_DIR 샌드박스 — 설치기와 동일 계약).
//  네트워크는 127.0.0.1 픽스처뿐 — 외부 무접촉.
//  실행: node kit/cli/lively.test.mjs   (npm test 체인에 포함)
//
// ⚠ CLI 는 **반드시 비동기(execFile)** 로 띄운다. 픽스처 게이트웨이가 이 프로세스에서 도니까 execFileSync 로 막으면
//  이벤트 루프가 멈춰 자식의 fetch 가 전부 타임아웃한다 → 모든 케이스가 '조용한 무동작'이 되어
//  무동작을 기대하는 테스트가 공허하게 통과한다(#858 이 실제로 당한 함정 — 같은 실수를 반복하지 않는다).
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";  // ⚠ 절대경로 동적 import 는 반드시 file:// URL 로 — 윈도우는 "d:" 를 프로토콜로 읽는다(#1510)
import { WIN, pathWith, sandboxEnv } from "../testlib/os-sandbox.mjs";
import { BAD_TOKEN, TOKEN, createLivelyCliFixture } from "../testlib/lively-cli-fixture.mjs";
// CLI 런처 심의 파일명 — 윈도우는 `.cmd` 배치다(user-install.mjs 의 CLI_SHIM_CMD). 이름을 가정하면 윈도우에서 어긋난다(#1510).
const SHIM = WIN ? "lively.cmd" : "lively";

const pExecFile = promisify(execFile);

const HERE = join(fileURLToPath(import.meta.url), "..");          // kit/cli
const KIT = join(HERE, "..");                                     // kit
const REPO = join(KIT, "..");                                     // 레포 루트
const CLI = join(HERE, "lively.mjs");
const { buildKitBundle } = await import(pathToFileURL(join(KIT, "generator", "build-context.mjs")));
const { CLI_SHIM, CLI_SHIM_CMD } = await import(pathToFileURL(join(KIT, "setup", "user-install.mjs")));
// winArg 는 POSIX CI 에서 실행되지 않으므로(WIN=false) 순수 함수로도 검증한다.
const { winArg, claudeMcpTargets, mcpCoverage, isLegacyLivelyMcp, upHoldLines, stripAnsi } = await import(pathToFileURL(CLI));

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const check = (n, cond, why) => (cond ? ok(n) : bad(n, why || "조건 불만족"));

const { BOX, GW, makeBundle, newHome, lively, serving, close } = await createLivelyCliFixture();

try {
  serving.body = makeBundle("v-aaa");

  // ① 로그인 — 틀린 토큰은 거부한다(아무 문자열이나 받아 두고 나중에 401 로 터지게 하지 않는다).
  {
    const h = newHome("h-badlogin");
    const r = await lively(h, ["login", "--gateway", GW, "--token", BAD_TOKEN], { expectFail: true });
    const saved = existsSync(join(h.home, ".lively", "token"));
    check("① 잘못된 토큰 거부 + 저장 안 함", r.code !== 0 && !saved, `code=${r.code} saved=${saved}`);
  }

  // ② 로그인 성공 — 토큰 0600 + gateway-url 은 /mcp 없이 저장(user-install.mjs 와 같은 계약).
  const H = newHome("h-main");
  {
    const r = await lively(H, ["login", "--gateway", `${GW}/mcp`, "--token", TOKEN]);
    const tp = join(H.home, ".lively", "token");
    // 윈도우엔 POSIX mode 비트가 없다(NTFS ACL) — node 는 0666 만 보고한다. 그 계약은 여기서 성립하지 않는다.
    const mode = WIN ? "600" : (statSync(tp).mode & 0o777).toString(8);
    const gw = readFileSync(join(H.home, ".lively", "gateway-url"), "utf8").trim();
    check("② 로그인 성공 · 토큰 0600 · gateway-url 정규화(/mcp 제거)",
      readFileSync(tp, "utf8") === TOKEN && mode === "600" && gw === GW,
      `mode=${mode} gw=${gw}`);
    check("② 로그인 출력에 신원 표시", r.err.includes("테스터"), r.err.slice(0, 200));
  }

  // ③ 설치 — 다운로드 → 검증 → user-install → MCP 등록 → 키트 버전 스탬프.
  {
    const r = await lively(H, ["install"]);
    const lv = join(H.home, ".lively");
    const stamped = readFileSync(join(lv, "kit-version"), "utf8").trim();
    const hooks = existsSync(join(lv, "hooks", "session-preload.mjs"));
    const cli = existsSync(join(lv, "lib", "lively.mjs"));
    const shim = existsSync(join(lv, "bin", SHIM));
    check("③ 설치 — 훅 · CLI · 심 · 버전 스탬프",
      stamped === "v-aaa" && hooks && cli && shim,
      `stamp=${stamped} hooks=${hooks} cli=${cli} shim=${shim}\n${r.err.slice(-400)}`);
    // #5013 — 대화를 한 번도 안 열었는데 조직 스킬이 이미 하네스 자리에 있어야 한다(스킬 목록을 대화 시작 때 한 번만
    //  읽는 하네스는 그래야 첫 대화에 보인다). 이 테스트에선 어떤 훅도 돌지 않으므로 파일이 있으면 설치가 받은 것이다.
    const preloaded = existsSync(join(H.home, ".claude", "skills", "org-preload-skill", "SKILL.md"));
    check("③ 설치 — 조직 스킬 미리 받기(대화 시작 전)",
      (serving.assetHits || 0) >= 1 && preloaded,
      `assetHits=${serving.assetHits || 0} preloaded=${preloaded}\n${r.err.slice(-400)}`);
    // 받기 스크립트는 claude 몫에서 stdout 에 재로드 JSON 을 낸다 — 설치의 stdout(앱 모드에선 NDJSON 이벤트 줄)에 새면 안 된다.
    check("③ 설치 — 미리 받기 출력이 CLI stdout 에 안 샘", !r.out.includes("reloadSkills"), r.out.slice(-300));
    // #5259 — 설치 끝은 어디서 켜면 맥락이 따라오나를 말한다(문구·범위별 갈래는 install-scope-notice.test.mjs).
    const done = r.err.indexOf("끝!");
    check("③ 설치 — 끝 안내가 실제 install 에서 나온다", done >= 0 && r.err.indexOf("회사 맥락", done) > done, r.err.slice(-300));
  }

  // ④ **MCP 등록 인자** — 이 CLI(registerClaudeMcp)와 register-clients.sh(scripts/ 소스 + kit/setup/ 트윈)는
  //  **동일한 헤더 세트**여야 한다. register-clients.sh 는 죽은 코드가 아니라 fresh 설치·멤버 온보딩의 주 경로다
  //  (deploy/install-kit.sh·provision-member.sh 가 직접 호출) — 어느 한쪽만 헤더를 더하면 그 경로로 깐 세션은
  //  헤더가 빠져 기능이 조용히 죽는다(#1007 리뷰). 그래서 아래 두 축으로 못박는다: (a) 이 CLI argv 를 리터럴로,
  //  (b) register-clients.sh 파일이 실제로 같은 3헤더를 등록하는지(드리프트 가드 — 안전망이 CLI 만 보지 않게).
  {
    const adds = H.argv().filter((l) => l.startsWith("mcp add"));
    // (a) #1079 — lively 는 **stdio 프록시**로 등록한다(http 직결은 VPN 미접속 세션에서 그 세션 내내 죽는다).
    //  종전 3헤더(토큰·세션귀속#852·실행모드#1007+)는 사라진 게 아니라 **프록시가 상류 호출에 붙인다** —
    //  그 계약은 lively-mcp-gateway.test.mjs(E11 파일토큰 우선 · E15 하네스 stamp)가 못박는다.
    //  Windows 는 심(lively.cmd) 대신 이 CLI 를 띄운 node.exe 로 lively.mjs 를 바로 띄운다 — 배치 실행이 막힌 PC 에서
    //   심을 가리키는 MCP 가 함께 죽기 때문이다(livelyStdioLaunch). 테스트 러너의 node 가 곧 그 node.exe 다.
    const shimPath = join(H.home, ".lively", "bin", SHIM);
    const launch = WIN ? `${process.execPath} ${join(H.home, ".lively", "lib", "lively.mjs")}` : shimPath;
    const want = `mcp add --transport stdio --scope user lively ${launch} mcp`;
    check("④ claude MCP 등록 argv 못박기(#1079 — lively = stdio 프록시)",
      adds.some((l) => l === want), `got=${JSON.stringify(adds)}\nwant=${JSON.stringify(want)}`);
    check("④ 설정에 평문 토큰이 실리지 않는다(#1079 — 신원은 런타임 토큰파일)",
      !adds.some((l) => l.includes("Bearer")), `got=${JSON.stringify(adds)}`);
    // (b) register-clients.sh parity — fresh 설치·멤버 온보딩의 주 경로다(deploy/install-kit.sh·provision-member.sh 가
    //  직접 호출). 여기가 CLI 와 다른 transport 로 등록하면 **그 경로로 깐 첫 세션은 여전히 http** 라 #1079 가 그대로 남는다.
    //  두 트윈(scripts/ 소스 · kit/setup/) 모두 본다 — 한쪽만 고치는 드리프트가 실제로 있었다.
    //
    //  ⚠ 종전엔 셸에서 `--transport stdio` **문자열**을 찾았다. 그런데 #2476 에서 등록을 셸의 `claude mcp add`
    //   에서 **파일 쓰기**(setup/mcp-register.mjs)로 내렸다 — 매니지드 중계가 나가는 컨테이너에 하네스
    //   바이너리가 있으리라는 보장이 없어서다. 구현 문자열을 요구하던 이 단언은 그 순간 거짓 실패를 냈다.
    //   그래서 **위임을 따라가 산출을 검사한다**: 셸이 등록기에 위임하는지 + 그 등록기가 CLI 와 같은 모양을
    //   내는지. 문자열이 아니라 성질이라 다음 구현 변경에도 안 깨지고, 진짜 드리프트는 여전히 잡는다.
    for (const rel of [["scripts", "register-clients.sh"], ["kit", "setup", "register-clients.sh"]]) {
      const sh = readFileSync(join(REPO, ...rel), "utf8");
      const code = sh.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
      check(`④ ${rel.join("/")} 가 등록기에 위임한다(하네스 바이너리를 부르지 않는다)`,
        /mcp-register\.mjs/.test(code) && !/(^|[;&|(]\s*)claude\s/m.test(code),
        `${rel.join("/")} 가 claude 를 직접 부르거나 등록기를 안 부른다 — 그 자리에 바이너리가 없으면 시딩이 통째로 죽는다(#2476)`);
    }
    {
      const { planServers } = await import(pathToFileURL(join(REPO, "kit", "setup", "mcp-register.mjs")).href);
      const [lively] = planServers({ shim: shimPath, shimUsable: true, storeUrl: "http://x/mcp", token: "T", env: {} });
      check("④ 등록기가 CLI 와 같은 모양을 낸다(parity — stdio 프록시 · args:[mcp])",
        lively.type === "stdio" && lively.command === shimPath && JSON.stringify(lively.args) === '["mcp"]',
        `got=${JSON.stringify(lively)}`);
      check("④ 등록기 stdio 경로에 평문 토큰이 없다(#1079)",
        !JSON.stringify(lively).includes("Bearer"), `got=${JSON.stringify(lively)}`);
    }
    // (c) self-update.mjs — 기존 멤버를 재설치 없이 옮기는 4번째 동기화 지점. stdio 마이그레이션과,
    //  롤백 시 살아나는 종전 헤더 계약을 **둘 다** 알고 있어야 한다.
    const selfUp = readFileSync(join(REPO, "kit", "hooks", "self-update.mjs"), "utf8");
    //  stdio 항목 모양은 stdio-launch.mjs 가 만든다(Windows node 직결 규칙과 한 곳) — 비 Windows 모양이 CLI 와 같은지 값으로 본다.
    const { livelyStdioEntry } = await import(pathToFileURL(join(REPO, "kit", "hooks", "stdio-launch.mjs")).href);
    const suEntry = livelyStdioEntry({ win: false, shim: shimPath, nodeExe: "", cliPath: "", sub: "mcp" });
    check("④ self-update.mjs 가 stdio 마이그레이션 + 롤백용 헤더 계약을 모두 안다(parity)",
      /stdio\("mcp"\)/.test(selfUp)
        && suEntry.command === shimPath && JSON.stringify(suEntry.args) === '["mcp"]'
        && selfUp.includes('"x-lively-session": "${LIVELY_SESSION_ID:-}"')
        && selfUp.includes('"x-lively-mode": "${LIVELY_MODE:-}"'),
      "self-update.mjs 가 stdio 마이그레이션 또는 헤더 계약 중 하나를 모른다(drift)");
    check("④ remove → add 순서(재실행 안전)",
      H.argv().indexOf("mcp remove lively") < H.argv().findIndex((l) => l.startsWith("mcp add")),
      JSON.stringify(H.argv()));
  }

  // ⑤ status — 최신이면 최신이라고, 구버전이면 업데이트 있다고 말한다(--json 계약).
  {
    const r = await lively(H, ["status", "--json"]);
    const st = JSON.parse(r.out);
    check("⑤ status: 인증 · 최신 · MCP 등록 감지",
      st.account.authenticated && st.kit.current && st.kit.local === "v-aaa" && st.harness.claude.mcp,
      JSON.stringify(st, null, 2).slice(0, 500));
    // #1431 — 등록과 별개로 **연결 상태**도 값으로 담는다(스텁이 `mcp get` 에 Status: ✔ 를 준다).
    check("⑤ status: MCP 연결 상태도 값으로 담는다(mcp get 의 Status 반영)",
      st.harness.claude.mcpConnected === true, JSON.stringify(st.harness, null, 2));
    check("⑤ status --json 은 stdout, 사람 출력은 stderr(파이프 안전)",
      r.out.trim().startsWith("{"), r.out.slice(0, 80));
  }

  // ⑥ update --check — 서버가 새 버전을 알리면 '업데이트 있음'. 설치는 하지 않는다.
  {
    serving.version = "v-bbb";
    const before = serving.installHits;
    const r = await lively(H, ["update", "--check"]);
    check("⑥ update --check: 새 버전 감지 + 다운로드 안 함",
      r.err.includes("v-bbb") && serving.installHits === before, `hits=${serving.installHits - before} err=${r.err.slice(0, 200)}`);
  }

  // ⑦ **손상 번들 거부** — 깨진 번들로 ~/.lively/hooks 를 덮으면 그 멤버의 모든 세션에서 훅이 죽는다.
  //     여기가 마지막 방어선이므로: 설치 실패 + **기존 설치 보존**을 둘 다 확인한다.
  {
    serving.body = makeBundle("v-bad", { corrupt: true });
    serving.version = "v-bad";
    const goodBefore = readFileSync(join(H.home, ".lively", "hooks", "session-preload.mjs"), "utf8");
    const r = await lively(H, ["update"], { expectFail: true });
    const goodAfter = readFileSync(join(H.home, ".lively", "hooks", "session-preload.mjs"), "utf8");
    const stamp = readFileSync(join(H.home, ".lively", "kit-version"), "utf8").trim();
    check("⑦ 손상 번들 거부 — 설치 실패 + 기존 훅·스탬프 보존",
      r.code !== 0 && goodAfter === goodBefore && stamp === "v-aaa",
      `code=${r.code} preserved=${goodAfter === goodBefore} stamp=${stamp}`);
    check("⑦ 손상 사유를 사람에게 말한다", /번들 손상/.test(r.err), r.err.slice(-200));
  }

  // ⑧ 조직 추가 MCP 서버 — mcp-servers.json 을 순회 등록(register-clients.sh 와 동일 동작).
  {
    serving.body = makeBundle("v-ccc", { mcpServers: [{ name: "notion", transport: "http", url: "https://n.example/mcp", enabled: true }] });
    serving.version = "v-ccc";
    const h = newHome("h-mcp");
    await lively(h, ["login", "--gateway", GW, "--token", TOKEN]);
    await lively(h, ["install"]);
    const adds = h.argv().filter((l) => l.startsWith("mcp add"));
    check("⑧ 조직 추가 MCP 서버도 등록 — 자동 업데이트가 못 하는 바로 그 일",
      adds.some((l) => l === "mcp add --transport http --scope user notion https://n.example/mcp"),
      JSON.stringify(adds));
  }

  // ⑨ **토큰 비유출** — 어떤 출력에도 토큰이 찍히면 안 된다(화면공유·CI 로그에 그대로 남는다).
  {
    const r1 = await lively(H, ["status"]);
    const r2 = await lively(H, ["doctor"], { expectFail: true }); // 손상 상태라 exit 1 일 수 있음 — 출력만 본다
    const leaked = [r1.out, r1.err, r2.out, r2.err].some((s) => s.includes(TOKEN));
    check("⑨ 토큰이 status·doctor 출력 어디에도 안 찍힌다", !leaked, "토큰 유출!");
  }

  // ⑩ uninstall --dry-run — 미리보기는 아무것도 지우지 않는다.
  {
    const h = newHome("h-dry");
    await lively(h, ["login", "--gateway", GW, "--token", TOKEN]);
    await lively(h, ["install"]);
    const before = existsSync(join(h.home, ".lively", "hooks", "session-preload.mjs"));
    await lively(h, ["uninstall", "--dry-run", "--yes"]);
    const after = existsSync(join(h.home, ".lively", "hooks", "session-preload.mjs"));
    check("⑩ uninstall --dry-run 은 아무것도 안 지운다", before && after, `before=${before} after=${after}`);
  }

  // ⑪ **심(shim) 동일성** — bootstrap.sh 가 만드는 심과 user-install.mjs 가 만드는 심이 바이트 동일해야 한다.
  //     (둘이 갈라지면 "부트스트랩으로 깔았을 때"와 "자동 업데이트로 깔렸을 때"의 lively 가 달라진다.)
  {
    const boot = readFileSync(join(HERE, "bootstrap.sh"), "utf8");
    const m = boot.match(/cat > "\$LIVELY_DIR\/bin\/lively" <<'SHIM'\n([\s\S]*?)\nSHIM\n/);
    check("⑪ 심 동일성 — bootstrap.sh == user-install.mjs (드리프트 방지)",
      !!m && m[1] + "\n" === CLI_SHIM, m ? "내용 불일치" : "bootstrap.sh 에서 심을 못 찾음");
  }

  // ⑪-win **Windows 심 동일성** — bootstrap.ps1 이 쓰는 .cmd 와 user-install.mjs 의 CLI_SHIM_CMD 가 바이트 동일해야 한다.
  //     POSIX CI 에선 PowerShell 을 못 돌리므로 **정적 비교**로 고정한다(스크립트가 하는 변환을 그대로 재현).
  //     줄바꿈까지 본다 — cmd.exe 의 여러 줄 `for /f … do ( … )` 는 LF-only 파일에서 동작이 들쭉날쭉하다.
  {
    const ps1 = readFileSync(join(HERE, "bootstrap.ps1"), "utf8");
    const m = ps1.match(/\$shim = @'\r?\n([\s\S]*?)\r?\n'@\r?\n/);
    // bootstrap.ps1 의 변환: LF 정규화 → CRLF → 말미 CRLF 추가.
    const asWritten = m ? m[1].replace(/\r\n/g, "\n").replace(/\n/g, "\r\n") + "\r\n" : null;
    check("⑪ 심 동일성(Windows) — bootstrap.ps1 == user-install.mjs (CRLF 포함)",
      asWritten === CLI_SHIM_CMD,
      m ? `bytes ps1=${asWritten?.length} installer=${CLI_SHIM_CMD.length}` : "bootstrap.ps1 에서 심을 못 찾음");
    check("⑪ Windows 심은 CRLF", CLI_SHIM_CMD.includes("\r\n") && !/[^\r]\n/.test(CLI_SHIM_CMD), "LF 가 섞였다");
  }

  // ⑪-arg **winArg** — Node 는 shell:true 에서 인자를 자동 quote 하지 않는다. 이 함수가 틀리면
  //     `--header "Authorization: Bearer <tok>"` 가 cmd.exe 에서 공백에서 두 토막 나 MCP 등록이 조용히 깨진다.
  //     POSIX CI 에선 이 코드가 한 번도 실행되지 않으므로(WIN=false) 순수함수로 직접 못박는다.
  {
    const cases = [
      ["lively", "lively"],                                        // 평범한 토큰은 그대로
      ["--transport", "--transport"],
      ["http://h:8080/mcp", "http://h:8080/mcp"],                   // : / 는 quote 불요
      ["Authorization: Bearer lvk_abc", '"Authorization: Bearer lvk_abc"'], // ← 공백: 이게 핵심(안 하면 두 토막)
      ["a&b", '"a&b"'], ["a|b", '"a|b"'], ["a>b", '"a>b"'], ["a%b", '"a%b"'],
      ['say "hi"', '"say \\"hi\\""'],                               // 내부 " 이스케이프
      // 말미 백슬래시: **인용할 때만** 배증한다. CommandLineToArgvW 는 백슬래시를 `"` 앞에서만 특별 취급하므로
      //  인용이 불필요한 `C:\path\` 는 그대로 두는 게 맞다 — 괜히 인용하면 `"C:\path\"` 가 되어 닫는 따옴표가 먹힌다.
      ["C:\\path\\", "C:\\path\\"],                                 // quote 불요 → 원형 보존(과잉 인용 금지)
      ["C:\\my path\\", '"C:\\my path\\\\"'],                       // 공백 → 인용 → 말미 백슬래시 배증
      ['x\\"y', '"x\\\\\\"y"'],                                     // " 앞 백슬래시 배증 + 이스케이프
    ];
    const bad = cases.filter(([inp, want]) => winArg(inp) !== want)
      .map(([inp, want]) => `${JSON.stringify(inp)} → ${JSON.stringify(winArg(inp))} (want ${JSON.stringify(want)})`);
    check("⑪ winArg — Windows 인자 quoting(공백·메타문자·백슬래시)", bad.length === 0, bad.join("\n      "));
  }

  // ⑫ **웹 설치 명령에 토큰이 없다** — 이번 프로젝트의 보안 핵심. 누가 다시 토큰을 구우면 여기서 막는다.
  {
    // installCmd 는 #1313 R37 에서 web/admin.ts → web/admin-install.ts 로 옮겼다(코드는 verbatim, 위치만 이동).
    const admin = readFileSync(join(REPO, "web", "admin-install.ts"), "utf8");
    const m = admin.match(/function installCmd\(([^)]*)\)\s*\{([\s\S]*?)\n\}/);
    const params = m ? m[1] : "";
    const body = m ? m[2] : "";
    check("⑫ installCmd 시그니처에 token 파라미터 없음", !!m && !/token/i.test(params), `params=(${params})`);
    check("⑫ installCmd 본문에 Bearer·토큰 보간 없음",
      !!m && !/Bearer|token/i.test(body), body.slice(0, 200));
    check("⑫ 설치 명령은 토큰리스 부트스트랩", /\/cli/.test(body) && /curl|irm/.test(body), body.slice(0, 200));
  }

  // ⑬ **번들 결정성** — CLI 를 번들에 넣어도 kit_version 지문이 흔들리면 안 된다.
  //     (흔들리면 전 멤버가 매 세션 재설치를 돈다 — #858 함정①.)
  {
    const a = mkdtempSync(join(BOX, "det-a-")), b = mkdtempSync(join(BOX, "det-b-"));
    buildKitBundle(a, { orgName: "테스트조직", orgLabel: "test", harness: "claude" });
    buildKitBundle(b, { orgName: "테스트조직", orgLabel: "test", harness: "claude" });
    const ca = readFileSync(join(a, "cli", "lively.mjs"), "utf8");
    const cb = readFileSync(join(b, "cli", "lively.mjs"), "utf8");
    check("⑬ 번들 결정성 — cli/lively.mjs 가 매번 같은 바이트", ca === cb, "다름(경로·시각이 구워졌나?)");
    check("⑬ 번들에 cli/lively.mjs 동봉 — 자동 업데이트가 CLI 를 배달한다", ca.length > 1000, `len=${ca.length}`);
  }

  // ⑭ PATH rc 블록 멱등 — 재설치해도 늘지 않는다(구표기 누적으로 훅이 두 벌 되던 사고의 rc 판).
  //  ⚠ 윈도우엔 셸 rc 개념이 없다 — wireCliPath 는 사용자 PATH 환경변수를 직접 손댄다(레지스트리/setx).
  //   그건 샌드박스 홈으로 격리할 수 없으므로(실기기 오염) 여기서 검증하지 않는다(#1510).
  if (WIN) console.log("skip ⑭ PATH rc 블록 — 윈도우는 셸 rc 가 아니라 사용자 PATH 환경변수를 쓴다");
  else {
    const h = newHome("h-rc");
    writeFileSync(join(h.home, ".zshrc"), "# 내 설정\nalias ll='ls -la'\n");
    await lively(h, ["login", "--gateway", GW, "--token", TOKEN]);
    await lively(h, ["install"]);
    await lively(h, ["install"]);
    const rc = readFileSync(join(h.home, ".zshrc"), "utf8");
    const n = (rc.match(/lively-managed \(PATH: cli\) >>>/g) || []).length;
    check("⑭ PATH rc 블록 멱등 — 재설치해도 1개", n === 1 && rc.includes("alias ll"), `blocks=${n}`);
  }

  // ⑯ **부트스트랩 e2e** — 웹이 건네는 그 한 줄(`curl … | sh`)을 진짜로 돌린다.
  //     이걸 안 돌리면 부트스트랩 스크립트는 아무도 실행하지 않는 코드가 된다. 실제로 그래서 버그가 하나 샜다:
  //     CLI 를 `lively.mjs.new` 로 받았더니 `node --check` 가 **확장자로 모듈 종류를 판정**해 CommonJS 로 파싱했고,
  //     최상위 import 가 SyntaxError → 멀쩡한 CLI 를 '손상'으로 거부했다. 그 회귀를 여기서 못박는다.
  {
    const h = newHome("h-boot");
    const boot = join(BOX, "bootstrap.sh");
    // 게이트웨이가 서빙하듯 주소를 굽는다(src/web.ts 의 serveBootstrap 과 동일 치환).
    writeFileSync(boot, readFileSync(join(HERE, "bootstrap.sh"), "utf8").replaceAll("__LIVELY_GATEWAY__", GW));
    const r = await pExecFile("sh", [boot], {
      env: { ...process.env, ...sandboxEnv({ home: h.home }), LIVELY_HOME: h.home, PATH: pathWith(h.bin) },
      timeout: 60000,
    }).catch((e) => ({ stdout: e.stdout ?? "", stderr: e.stderr ?? String(e.message), failed: true }));

    const cli = join(h.home, ".lively", "lib", "lively.mjs");
    const shim = join(h.home, ".lively", "bin", "lively");
    const gwFile = existsSync(join(h.home, ".lively", "gateway-url"))
      ? readFileSync(join(h.home, ".lively", "gateway-url"), "utf8").trim() : "";
    check("⑯ 부트스트랩 — CLI · 심 · 게이트웨이 기록",
      !r.failed && existsSync(cli) && existsSync(shim) && gwFile === GW,
      `failed=${!!r.failed} cli=${existsSync(cli)} shim=${existsSync(shim)} gw=${gwFile}\n${r.stderr.slice(-300)}`);
    // 받은 CLI 가 정말 실행 가능한 ESM 인가(위 버그의 핵심 — 파일이 있어도 깨졌으면 소용없다).
    check("⑯ 내려받은 CLI 가 실행 가능(ESM 구문 온전)",
      existsSync(cli) && execFileSync(process.execPath, ["--check", cli], { stdio: "pipe" }) !== null, "구문 오류");
    // 부트스트랩은 **토큰을 만들지 않는다** — 이번 프로젝트의 보안 핵심(설치 한 줄에 비밀 없음).
    check("⑯ 부트스트랩은 토큰을 만들지 않는다", !existsSync(join(h.home, ".lively", "token")), "토큰 파일이 생겼다");
    // 비대화형이면 다음 할 일을 알려준다(CI·원격 스크립트 — TTY 가 없으면 setup 인계 대신 안내).
    check("⑯ 비대화형 — 다음 단계 안내", /lively login/.test(r.stderr), r.stderr.slice(-200));
  }
} finally {
  close();
}

// ── MCP 등록 대상·커버리지·잔재 판정 (#1541 실기기) ──────────────────────────
// 실측: 웹터미널 세션은 CLAUDE_CONFIG_DIR=<프로필> 로 뜨는데 키트는 기본 위치에만 등록했다.
//  → 노드 웹세션엔 lively MCP 가 영원히 안 보였고, status 는 '어딘가 있음' 을 ✓ 로 표시해 오진을 도왔다.
{
  const J = (...p) => p.join("/");
  const T = (o) => claudeMcpTargets({ join: J, ...o });

  // ① 지목이 있으면 그것만 — 게이트웨이가 멤버 한 명의 프로필을 프로비저닝할 때 남의 프로필을 건드리면 안 된다(#1014).
  check("MCP대상 지목되면 그 한 곳만",
    JSON.stringify(T({ env: { CLAUDE_CONFIG_DIR: "/p/yoon/claude" }, profilesRoot: "/r", exists: () => true, listDirs: () => ["a", "b"] }))
      === JSON.stringify([{ configDir: "/p/yoon/claude", label: "지정된 프로필" }]),
    "지목을 무시하고 퍼뜨렸다");

  // ② 지목이 없으면 기본 + 이 PC 의 프로필 전부. 기본이 **첫** 대상이어야 한다(종전 동작 보존).
  const t2 = T({ env: {}, profilesRoot: "/r", exists: () => true, listDirs: () => ["yoon", "amorite"] });
  check("MCP대상 기본이 첫 항목", t2[0].configDir === null, `첫 항목=${JSON.stringify(t2[0])}`);
  check("MCP대상 프로필까지 포함(정렬)",
    JSON.stringify(t2.map((x) => x.configDir)) === JSON.stringify([null, "/r/amorite/claude", "/r/yoon/claude"]),
    JSON.stringify(t2.map((x) => x.configDir)));

  // ③ 프로필 폴더가 없거나 못 읽어도 기본 하나는 나온다(등록이 통째로 죽지 않게).
  check("MCP대상 프로필 없음 → 기본만",
    JSON.stringify(T({ env: {}, profilesRoot: "/r", exists: () => true, listDirs: () => [] })) === JSON.stringify([{ configDir: null, label: "기본" }]),
    "프로필 0개인데 기본이 사라졌다");
  check("MCP대상 listDirs throw → 기본만",
    T({ env: {}, profilesRoot: "/r", exists: () => true, listDirs: () => { throw new Error("EACCES"); } }).length === 1,
    "권한 오류에 등록 전체가 죽는다");
  // claude dir 이 아직 없는 슬러그는 제외 — 세션이 만들기 전 자리에 미리 쓰지 않는다.
  check("MCP대상 claude dir 없는 슬러그 제외",
    T({ env: {}, profilesRoot: "/r", exists: (p) => p === "/r/yoon/claude", listDirs: () => ["yoon", "ghost"] }).length === 2,
    "존재하지 않는 프로필 dir 을 대상에 넣었다");
  check("MCP대상 빈 CLAUDE_CONFIG_DIR 는 지목이 아니다",
    T({ env: { CLAUDE_CONFIG_DIR: "   " }, profilesRoot: "/r", exists: () => true, listDirs: () => [] })[0].configDir === null,
    "공백 문자열을 지목으로 읽었다");

  // ④ 커버리지 — '어딘가 있음' 이 아니라 '어디가 빠졌나' 를 낸다.
  const tg = [{ configDir: null, label: "기본" }, { configDir: "/r/yoon/claude", label: "프로필 yoon" }];
  const cov = mcpCoverage("lively", tg, (cd) => (cd === null ? { command: "x" } : null));
  check("커버리지 any/all 분리", cov.any === true && cov.all === false, JSON.stringify(cov));
  check("커버리지 빠진 곳을 이름으로", JSON.stringify(cov.missing) === JSON.stringify(["프로필 yoon"]), JSON.stringify(cov.missing));
  const cov2 = mcpCoverage("lively", tg, () => ({ command: "x" }));
  check("커버리지 전부 있으면 missing 비어 있음", cov2.all === true && cov2.missing.length === 0, JSON.stringify(cov2));

  // ⑤ 잔재 판정 — 이름만으로 지우지 않는다(사람이 같은 이름을 쓸 수 있다).
  const GW = "https://dev.lvly.io";
  check("잔재: 우리 게이트웨이의 /mcp 면 제거 대상",
    isLegacyLivelyMcp("lively-store", { url: "http://dev.lvly.io:8080/mcp" }, GW) === true, "실측된 잔재를 못 잡았다");
  check("잔재: 남의 호스트면 건드리지 않는다",
    isLegacyLivelyMcp("lively-store", { url: "https://someone.else/mcp" }, GW) === false, "남의 서버를 지우려 했다");
  check("잔재: 경로가 /mcp 가 아니면 아니다",
    isLegacyLivelyMcp("lively-store", { url: "https://dev.lvly.io/other" }, GW) === false, "무관한 경로를 잔재로 봤다");
  check("잔재: 목록에 없는 이름은 아니다",
    isLegacyLivelyMcp("lively", { url: "https://dev.lvly.io/mcp" }, GW) === false, "현역 이름을 잔재로 봤다");
  for (const bad2 of [null, {}, { url: "" }, { url: "not a url" }])
    check(`잔재: 망가진 항목(${JSON.stringify(bad2)})에 throw 없음`, isLegacyLivelyMcp("lively-store", bad2, GW) === false, "throw 또는 오판");
}

// ── status 의 «올리지 않고 둔 것»(#5952) — 올리기 훅이 새 파일을 보류했거나 폴더를 통째로 뺐으면 **보여야 한다** ──
//  종전 화면은 «올린 변경 0개» 한 줄뿐이라 «올릴 것이 없다» 와 구분되지 않았다(새 결과물이 안 올라가는데 아무도 몰랐다).
{
  const plain = (up) => upHoldLines(up).map((l) => stripAnsi(l).trim());
  check("보류 없음 → 줄 없음", plain({ pushed: 3, held: 0, truncated: null, bulk: [], unopenable: [] }).length === 0, "보류가 없는데 줄을 냈다");
  check("구 기록(새 필드 없음) · 기록 없음 → 줄 없음", plain({ pushed: 0, conflicts: [] }).length === 0 && plain(null).length === 0, "구 기록에서 throw 또는 줄을 냈다");
  const held = plain({ held: 12, truncated: { local: true, server: false }, bulk: [], unopenable: [] });
  check("보류 → 몇 개를 왜 안 올렸는지", held.some((l) => l.includes("새 파일 12개") && l.includes("이 폴더를 끝까지") && l.includes("5,000")), JSON.stringify(held));
  const srv = plain({ held: 2, truncated: { local: false, server: true } });
  check("서버 목록이 잘린 보류 → 서버 쪽이라고 말한다", srv.some((l) => l.includes("서버의 파일 목록이")), JSON.stringify(srv));
  const bulk = plain({ held: 0, bulk: [{ path: "영상/frames", files: 4986 }] });
  check("뺀 폴더 → 이름과 파일 수", bulk.length === 1 && bulk[0].includes("영상/frames") && bulk[0].includes("4986"), JSON.stringify(bulk));
  const dead = plain({ unopenable: [{ path: "소개 영상.mp4", why: "25MiB 를 넘는 파일이라 올리지 않음(31.0MiB)" }] });
  check("답에 적었지만 서버에 없는 파일 → 경로와 까닭", dead.length === 1 && dead[0].includes("소개 영상.mp4") && dead[0].includes("25MiB") && dead[0].includes("서버에 없음"), JSON.stringify(dead));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
