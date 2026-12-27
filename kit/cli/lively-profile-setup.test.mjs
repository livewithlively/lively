#!/usr/bin/env node
// CLI가 프로필을 고르고, 로그인과 첫 설정을 수행하고, 이 컴퓨터의 상태를 보고하는지 검증한다.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { CLI, OLD_TOKEN, TOKEN, createLivelyCliFixture } from "../testlib/lively-cli-fixture.mjs";
import { closedPath, offlineLivelyEnv, pathWith, sandboxEnv, writeStubBin } from "../testlib/os-sandbox.mjs";
import { loginEscapeToken } from "./lively.mjs";

const pExecFile = promisify(execFile);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const check = (n, cond, why) => (cond ? ok(n) : bad(n, why || "조건 불만족"));

const { BOX, GW, lively, makeBundle, newHome, serving, close } = await createLivelyCliFixture();
try {
  // ⑰ backupUserMcp — 비파괴 라운드트립의 설치측 절반: 유저가 라이블리 전부터 쓰던 org-겹침 MCP 를
  //   덮어쓰기 전 스냅샷(유저 원본) + **최초 1회**(재설치가 이미 덮어쓴 라이블리 값으로 백업 오염 안 함).
  //   서브프로세스 — LIVELY_HOME 샌드박스를 import 전에 걸어야 lively.mjs 의 HOME 상수가 박스로 굳는다(실기기 무접촉). claude 불요.
  {
    const box = mkdtempSync(join(tmpdir(), "lively-bak-"));
    mkdirSync(join(box, ".lively"), { recursive: true });
    writeFileSync(join(box, ".claude.json"), JSON.stringify({ mcpServers: { linear: { type: "http", url: "https://user.example/mcp" } } }));
    const probe = join(box, "probe.mjs");
    writeFileSync(probe, [
      `import { backupUserMcp } from ${JSON.stringify(pathToFileURL(CLI).href)};`,   // 절대경로 그대로면 윈도우에서 죽는다(#1510)
      `import { writeFileSync as w } from "node:fs";`,
      `backupUserMcp("linear"); backupUserMcp("notion");`,                                    // linear=유저것, notion=부재(null)
      `w(${JSON.stringify(join(box, ".claude.json"))}, JSON.stringify({mcpServers:{linear:{type:"http",url:"https://org.example/mcp"}}}));`, // 라이블리가 덮어쓴 상태 모사
      `backupUserMcp("linear");`,                                                             // 재호출 — 최초1회면 유저 원본 유지
    ].join("\n"));
    // ⚠ CLAUDE_CONFIG_DIR 를 명시적으로 비운다 — 안 그러면 개발자 셸의 값이 새어들어 엉뚱한 파일을 보게 된다.
    execFileSync(process.execPath, [probe], { env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOME: box, CLAUDE_CONFIG_DIR: "" }, stdio: "ignore" });
    let bak = {}; try { bak = JSON.parse(readFileSync(join(box, ".lively", "mcp-user-backup.json"), "utf8")); } catch { /* */ }
    check("⑰ backupUserMcp — 유저 원본 스냅샷 + 부재는 null + 최초1회(재설치 오염 방지)",
      !!(bak.linear && bak.linear.url === "https://user.example/mcp") && bak.notion === null, JSON.stringify(bak));
    rmSync(box, { recursive: true, force: true });
  }

  // ⑰-b **프로필 격리(#346)에서 백업이 올바른 .claude.json 을 본다** — claude 는 `--scope user` 를
  //   CLAUDE_CONFIG_DIR 밑에 쓴다(deploy/provision-profile.sh:37). $HOME 고정으로 읽으면 유저 원본을 못 보고
  //   null 로 굳어 uninstall 이 유저의 linear 를 **자격증명째 지운다**(#744 갭 재발). 함정: $HOME 쪽에도 파일이
  //   있는데 **다른 내용**이면 어느 쪽을 읽는지가 드러난다 → 두 파일을 다르게 둬서 못박는다.
  {
    const box = mkdtempSync(join(tmpdir(), "lively-bak-profile-"));
    const prof = join(box, "profile-claude");
    mkdirSync(join(box, ".lively"), { recursive: true });
    mkdirSync(prof, { recursive: true });
    // $HOME 쪽 — claude 가 **안 읽는** 파일(프로필 격리 시). 여기엔 linear 가 없다.
    writeFileSync(join(box, ".claude.json"), JSON.stringify({ mcpServers: {} }));
    // CLAUDE_CONFIG_DIR 쪽 — claude 가 **실제로 읽고 쓰는** 파일. 유저의 linear 가 여기 있다.
    writeFileSync(join(prof, ".claude.json"), JSON.stringify({ mcpServers: { linear: { type: "http", url: "https://user-profile.example/mcp" } } }));
    const probe = join(box, "probe.mjs");
    writeFileSync(probe, [
      `import { backupUserMcp } from ${JSON.stringify(pathToFileURL(CLI).href)};`,   // 절대경로 그대로면 윈도우에서 죽는다(#1510)
      `backupUserMcp("linear");`,
    ].join("\n"));
    execFileSync(process.execPath, [probe], { env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOME: box, CLAUDE_CONFIG_DIR: prof }, stdio: "ignore" });
    let bak = {}; try { bak = JSON.parse(readFileSync(join(box, ".lively", "mcp-user-backup.json"), "utf8")); } catch { /* */ }
    check("⑰-b backupUserMcp — 프로필 격리(#346)에서 CLAUDE_CONFIG_DIR 의 .claude.json 을 본다",
      !!(bak.linear && bak.linear.url === "https://user-profile.example/mcp"), JSON.stringify(bak));
    rmSync(box, { recursive: true, force: true });
  }

  // ⑰-d ★ **#1541 — 프로필 dir 까지 등록한다.** 웹터미널 세션은 CLAUDE_CONFIG_DIR=<프로필> 로 뜨는데
  //   키트가 기본 위치에만 등록해서, 노드 웹세션엔 lively MCP 가 **영원히 안 보였다**(실기기 확인).
  //   판정은 argv 가 아니라 **스텁 claude 가 받은 CLAUDE_CONFIG_DIR** 로 한다 — 등록 파일을 고르는 게 그 값이다.
  //   ⚠ '기본 위치' 겨냥은 그 변수가 **없어야** 한다(빈 문자열이면 claude 가 '설정됨' 으로 읽는다).
  {
    const h = newHome("mcp-profile-fanout");
    const prof = join(h.home, ".lively", "profiles", "yoon", "claude");
    mkdirSync(prof, { recursive: true });
    mkdirSync(join(h.home, ".lively", "profiles", "ghost"), { recursive: true });   // claude dir 없음 → 대상 제외
    writeFileSync(join(h.home, ".lively", "mcp-servers.json"), JSON.stringify({ servers: [] }));
    const probe = join(h.home, "probe-1541.mjs");
    writeFileSync(probe, [
      `import { registerClaudeMcp } from ${JSON.stringify(pathToFileURL(CLI).href)};`,
      "registerClaudeMcp();",
    ].join("\n"));
    execFileSync(process.execPath, [probe], {
      env: {
        ...process.env, ...offlineLivelyEnv(), HOME: h.home, USERPROFILE: h.home, LIVELY_HOME: h.home,
        PATH: pathWith(h.bin), LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "",
        CLAUDE_CONFIG_DIR: "",   // 지목 없음 — 빈 문자열을 '지목' 으로 읽으면 프로필이 통째로 빠진다
      },
      stdio: "ignore",
    });
    const ccds = new Set(h.ccds());
    check("⑰-d ★ #1541 기본 위치를 겨냥할 때 CLAUDE_CONFIG_DIR 를 **지운다**(빈 문자열로 두지 않는다)",
      ccds.has("(unset)"), `본 값=${JSON.stringify([...ccds])}`);
    check("⑰-d ★ #1541 프로필 dir 에도 등록한다(웹터미널 세션이 읽는 곳)",
      ccds.has(`[${prof}]`), `본 값=${JSON.stringify([...ccds])} · 기대 포함=[${prof}]`);
    check("⑰-d claude dir 없는 슬러그는 겨냥하지 않는다",
      ![...ccds].some((x) => x.includes("ghost")), `본 값=${JSON.stringify([...ccds])}`);
  }

  // ⑰-c **#1593 — 샌드박스(LIVELY_HOME)가 라이브 ~/.claude.json 을 오염시키면 안 된다.**
  //   실측 사고: `LIVELY_HOME=<임시> lively login` 이 **실사용자** ~/.claude.json 에 그 임시 경로를 구웠고,
  //   임시 디렉터리가 지워지자 lively MCP 가 ENOENT 로 **통째로 안 떴다** — 이후 모든 세션이 조직 맥락을 잃는다.
  //   등록되는 command 값은 LIVELY_HOME 기반인데 기록되는 파일만 실 HOME 이라 둘이 어긋난 것이다.
  //  ⚠ 이 케이스는 HOME 과 LIVELY_HOME 을 **일부러 다르게** 준다. 위 lively() 처럼 둘을 같은 값으로 주면
  //   자식 HOME 주입이 빠져 있어도 결과가 같아 **결함이 드러나지 않는다** — 그게 이 버그가 오래 숨은 이유다.
  //  ⚠ 판정은 argv 가 아니라 **스텁 claude 가 받은 HOME** 으로 한다(등록 파일을 고르는 게 그 값이므로).
  {
    const h = newHome("mcp-home-isolation");
    const live = join(BOX, "pretend-live-home");   // '실사용자 홈' 대역 — 여기로 새면 실패다
    mkdirSync(join(live, ".claude"), { recursive: true });
    mkdirSync(join(h.home, ".lively"), { recursive: true });
    writeFileSync(join(h.home, ".lively", "mcp-servers.json"), JSON.stringify({ servers: [] }));
    const probe = join(h.home, "probe-1593.mjs");
    writeFileSync(probe, [
      `import { registerClaudeMcp } from ${JSON.stringify(pathToFileURL(CLI).href)};`,   // 절대경로 그대로면 윈도우에서 죽는다(#1510)
      "registerClaudeMcp();",
    ].join("\n"));
    execFileSync(process.execPath, [probe], {
      // HOME=가짜 실홈 · LIVELY_HOME=샌드박스 — 어긋난 상태를 그대로 재현한다.
      env: {
        ...process.env, ...offlineLivelyEnv(),
        HOME: live, USERPROFILE: live,          // 윈도우는 os.homedir() 가 USERPROFILE 을 본다(#1510)
        LIVELY_HOME: h.home, CLAUDE_CONFIG_DIR: "",
        PATH: pathWith(h.bin), LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "",
      },
      stdio: "ignore",
    });
    const seen = h.homes();
    check("⑰-c ★ #1593 MCP 등록이 부르는 claude 는 샌드박스 HOME 을 받는다(실사용자 홈 무접촉)",
      seen.length > 0 && seen.every((x) => x === h.home),
      `claude 가 받은 HOME=${JSON.stringify(seen)} · 기대=${h.home} · 실홈대역=${live}`);
  }

  // ⑱ **#916 — 스테일 LIVELY_TOKEN 이 파일 토큰을 이기면 안 된다.**
  //   설치기가 codex 용으로 rc 에 `export LIVELY_TOKEN="$(cat ~/.lively/token)"` 를 심으므로, 로그인 **후**
  //   같은 셸의 env 는 옛 토큰이다. 그 상태로 `lively install` 을 돌리면 옛 코드는 옛 토큰을 .claude.json 에
  //   구웠다(둘 다 유효하니 401 도 안 나고 전 단계가 ✓ 로 보인다 = 조용한 파손).
  //   여기서 검증하는 건 "어느 신원이 .claude.json 에 구워졌나" — 그게 이 버그의 실제 피해다.
  {
    serving.body = makeBundle("v-ddd");
    serving.version = "v-ddd";
    const h = newHome("h-916-stale");
    await lively(h, ["login", "--gateway", GW, "--token", TOKEN]);          // 파일 = 새 토큰
    await lively(h, ["install"], { env: { LIVELY_TOKEN: OLD_TOKEN } });     // 셸 env = 스테일 옛 토큰
    const adds = h.argv().filter((l) => l.startsWith("mcp add"));
    // #1079 로 이 버그의 표면이 바뀌었다 — lively 는 **stdio 프록시**라 설정에 토큰이 아예 안 들어간다.
    //  그래서 "어느 토큰이 구워졌나"가 아니라 "**어떤 토큰도 안 구워진다**"가 종결 조건이다(신원 선택은
    //  런타임으로 이동했고, 거기서도 파일이 env 를 이긴다 — lively-mcp-gateway.test.mjs E11 이 못박는다).
    const livelyAdd = adds.filter((l) => /\slively\s/.test(l));
    const leaked = adds.filter((l) => l.includes(TOKEN) || l.includes(OLD_TOKEN));
    check("⑱ #916/#1079 — install 이 .claude.json 에 토큰을 굽지 않는다(lively=stdio 프록시)",
      livelyAdd.length > 0 && livelyAdd.every((l) => l.includes("--transport stdio")) && leaked.length === 0,
      `lively=${JSON.stringify(livelyAdd)} leaked=${JSON.stringify(leaked)}`);
  }

  // ⑱-c **#5650 — `login --use-env-token --json-events`**: 데스크톱 앱이 방금 받은 토큰을 env 로 넘긴다.
  //   이벤트 모드에선 interactive() 가 참이라, 파일 토큰이 있으면 종전 분기표는 env 를 버리고 브라우저 흐름을 **한 번 더** 열었다.
  //   단언은 부작용으로 한다: 파일 토큰이 env 의 것으로 바뀌었나 · 장치 흐름 요청이 나갔나(=0 이어야) · 끝 이벤트.
  {
    const h = newHome("h-5650-envtok");
    await lively(h, ["login", "--gateway", GW, "--token", TOKEN]);                               // 파일 = TOKEN
    const r = await lively(h, ["login", "--gateway", GW, "--use-env-token", "--json-events"], { env: { LIVELY_TOKEN: OLD_TOKEN } });
    const ev = r.out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const saved = readFileSync(join(h.home, ".lively", "token"), "utf8").trim();
    check("⑱-c #5650 — --use-env-token 은 파일이 있어도 env 토큰으로 로그인한다(브라우저 흐름 없음)",
      r.code === 0 && saved === OLD_TOKEN && ev.some((e) => e.t === "end" && e.ok) && !ev.some((e) => e.t === "prompt"),
      `code=${r.code} saved=${saved} ev=${JSON.stringify(ev).slice(0, 300)} err=${r.err.slice(0, 200)}`);
    const r2 = await lively(h, ["login", "--gateway", GW, "--use-env-token", "--json-events"], { env: { LIVELY_TOKEN: "" }, expectFail: true });
    const saved2 = readFileSync(join(h.home, ".lively", "token"), "utf8").trim();
    check("⑱-c #5650 — --use-env-token 인데 env 가 비면 실패하고 파일은 그대로",
      r2.code !== 0 && saved2 === OLD_TOKEN && /LIVELY_TOKEN/.test(r2.err), `code=${r2.code} saved=${saved2} err=${r2.err.slice(0, 200)}`);
    const r3 = await lively(h, ["login", "--gateway", GW, "--use-env-token", "--token", TOKEN], { env: { LIVELY_TOKEN: TOKEN }, expectFail: true });
    check("⑱-c #5650 — --use-env-token 과 --token 을 같이 주면 거절(토큰은 argv 로 받지 않는다)",
      r3.code !== 0 && readFileSync(join(h.home, ".lively", "token"), "utf8").trim() === OLD_TOKEN, `code=${r3.code}`);
  }

  // ⑱-d **#6535 — 로그아웃 뒤(토큰 · 노드 없이 gateway-url 한 줄만 남은 PC) 앱이 자기 로그인으로 CLI 를 다른 워크스페이스에 잇는다.**
  //   데스크톱 앱(desktop/main cli-login.mjs)은 이 PC 를 «연결 없음» 으로 보고 `login --gateway <지금 워크스페이스> --use-env-token` 을 부른 뒤
  //   업데이트한다. 그 판단은 CLI 가 이 상태에서 그 로그인을 받아 준다는 전제 위에 있다 — 여기서 진짜 CLI 로 못박는다.
  //   단언은 부작용으로: 파일(gateway-url · token)이 새 곳으로 바뀌었나 · 키트를 그 로그인으로 받았나(/install 요청 수) · 종료코드.
  //   대조: 같은 상태에서 로그인 없이 `update` 를 부르면 CLI 는 «먼저 `lively login`» 으로 죽는다(앱이 예전에 화면에 그대로 띄운 글) —
  //   앱이 그 전에 로그인을 맞춰야 하는 까닭이다. 그리고 노드가 남아 있으면(살아 있는 연결) 다른 곳으로의 로그인을 CLI 가 거절한다 —
  //   앱이 그 판을 «elsewhere» 로 건드리지 않는 까닭이다.
  {
    const h = newHome("h-6535-relogin");
    const lv = join(h.home, ".lively");
    const OLD_WS = "http://127.0.0.1:1";                                     // 로그아웃 전에 매였던 곳(지금은 닿지 않는다)
    await lively(h, ["login", "--gateway", GW, "--token", TOKEN]);           // 처음 설정과 같은 판을 만든 뒤
    rmSync(join(lv, "token"));                                               // 로그아웃이 남기는 모양으로 — 토큰 · 노드 없음, gateway-url 은 옛 곳
    writeFileSync(join(lv, "gateway-url"), OLD_WS + "\n");
    const dead = await lively(h, ["update", "--json-events"], { expectFail: true });
    check("⑱-d #6535 — 로그아웃 뒤 로그인 없이 update 하면 CLI 는 «lively login» 으로 죽는다(앱이 먼저 로그인을 맞춰야 하는 까닭)",
      dead.code !== 0 && /lively login/.test(dead.out + dead.err), `code=${dead.code} out=${(dead.out + dead.err).slice(0, 200)}`);
    const hits0 = serving.installHits;
    const r = await lively(h, ["login", "--gateway", GW, "--use-env-token", "--json-events"], { env: { LIVELY_TOKEN: TOKEN } });
    const gwNow = readFileSync(join(lv, "gateway-url"), "utf8").trim();
    const tokNow = existsSync(join(lv, "token")) ? readFileSync(join(lv, "token"), "utf8").trim() : "";   // 거절됐으면 없다 — 던지지 않고 FAIL 로 남긴다
    check("⑱-d #6535 — gateway-url 한 줄만 남은 PC 는 다른 워크스페이스로의 앱 로그인(--use-env-token)을 받는다",
      r.code === 0 && gwNow === GW && tokNow === TOKEN, `code=${r.code} gw=${gwNow} err=${r.err.slice(0, 200)}`);
    const up = await lively(h, ["update", "--json-events"]);
    check("⑱-d #6535 — 앱이 로그인을 맞춘 뒤의 update 는 그 로그인으로 키트를 받는다",
      up.code === 0 && serving.installHits > hits0 && !/lively login/.test(up.out + up.err), `code=${up.code} hits=${serving.installHits - hits0} err=${up.err.slice(0, 200)}`);
    //  노드 접속정보가 남은 PC(살아 있는 연결)는 다른 곳으로의 로그인을 거절한다 — 앱은 이 판을 건드리지 않는다(elsewhere).
    const h2 = newHome("h-6535-node-elsewhere");
    const lv2 = join(h2.home, ".lively");
    mkdirSync(lv2, { recursive: true });
    writeFileSync(join(lv2, "gateway-url"), OLD_WS + "\n");
    writeFileSync(join(lv2, "node-agent.env"), `LIVELY_GATEWAY_URL=${OLD_WS}\nLIVELY_NODE_ID=e2e\n`);
    const r2 = await lively(h2, ["login", "--gateway", GW, "--use-env-token", "--json-events"], { env: { LIVELY_TOKEN: TOKEN }, expectFail: true });
    check("⑱-d #6535 — 노드가 다른 곳에 매인 PC 는 다른 워크스페이스로의 로그인을 CLI 가 거절한다(앱의 elsewhere 와 같은 선)",
      r2.code !== 0 && readFileSync(join(lv2, "gateway-url"), "utf8").trim() === OLD_WS && !existsSync(join(lv2, "token")),
      `code=${r2.code} err=${r2.err.slice(0, 200)}`);
  }

  // ⑱-b **#2617 — 게이트웨이 주소도 파일이 SoT.** 바로 위 ⑱(#916)이 token() 에 적용한 판정의 **나머지 절반**이다.
  //   env 는 override 가 아니라 '파일의 캐시'다(셸 rc 가 로그인 시각의 값을 export 하고, 라이블리 세션은 tmux
  //   pane 이라 **서버가 처음 뜬 시점의 환경**을 물려받는다). 그래서 env-우선과 파일-우선이 갈리는 경우가
  //   정확히 하나뿐이고 그게 곧 버그다 — **주소를 바꾼 뒤**. 그때 env 가 이기면 살아 있는 세션이 전부 옛
  //   게이트웨이로 나가 401 을 받는데, 토큰은 멀쩡하므로 재로그인으로는 낫지 않는다(doctor 는 '토큰 만료'로 오진했다).
  //   실측 2026-09-03: 8/26 에 뜬 tmux 서버가 9/1 의 주소 변경을 못 따라가 그 박스의 lively-local MCP 가 세션 내내
  //   401 → repo_worktree 를 못 써 워크트리가 서버 대장에 안 잡혔고 workspace_reclaim 이 회수 대상을 통째로 못 봤다.
  //   ⚠ env 에 **죽은 주소**를 준다 — env 가 이기면 그리로 나가 인증이 통째로 실패하므로, 파일-우선이 깨지는
  //    순간 이 검사가 빨간불이 된다(수정 전 코드에서 실제로 빨간불임을 확인하고 넣었다 — 공허하게 통과하지 않는다).
  {
    const h = newHome("h-2617-gw");
    await lively(h, ["login", "--gateway", GW, "--token", TOKEN]);                              // 파일 = 새 주소
    const DEAD = "http://127.0.0.1:1";                                                          // 아무도 안 듣는다(즉시 거부)
    const r = await lively(h, ["status", "--json"], { env: { LIVELY_GATEWAY_URL: DEAD } });     // 셸 env = 스테일 옛 주소
    const st = JSON.parse(r.out);
    check("⑱-b #2617 — 주소는 파일이 env 를 이긴다(주소를 바꾸면 살아있는 셸도 새 주소로)",
      st.gateway.url === GW && st.account.authenticated === true,
      `기대 ${GW}/auth=true · 실제 ${st.gateway.url}/auth=${st.account.authenticated}`);
    // 무회귀 — 파일이 없으면 env 로 폴백해야 한다. 프로비저닝·CI 는 파일을 안 만들고 env 로만 주소를 준다
    //  ('파일 우선' 을 '파일만' 으로 바꾸면 그 경로가 통째로 죽는다 — #916 이 token() 에서 지킨 것과 같은 폴백).
    rmSync(join(h.home, ".lively", "gateway-url"));
    const r2 = await lively(h, ["status", "--json"], { env: { LIVELY_GATEWAY_URL: GW } });
    check("⑱-b #2617 — 파일이 없으면 env 로 폴백(프로비저닝·CI 무회귀)",
      JSON.parse(r2.out).gateway.url === GW, r2.out.slice(0, 200));
  }

  // ⑲ **#916 — 로그인 탈출구 분기표**(loginEscapeToken). 이 분기는 **제어단말(/dev/tty)이 있어야** 밟히는데
  //   execFile 하네스엔 없다 → winArg 와 같은 이유로 순수함수를 직접 못박는다(lively.mjs:93-102 참조).
  //   핵심: '파일 있음 + 대화형' = 키트 사용자의 재로그인 → env 무시 → 브라우저 흐름. 이게 #916 의 조건.
  {
    const T = "lvk_env", F = "lvk_file", G = "lvk_flag";
    const cases = [
      // [설명,                              입력,                                                          기대]
      ["--token 은 언제나 이긴다(대화형)",    { flagToken: G, envToken: T, fileToken: F, isInteractive: true },  G],
      ["--token 은 언제나 이긴다(비대화형)",  { flagToken: G, envToken: T, fileToken: F, isInteractive: false }, G],
      ["#916: 파일+대화형 → env 무시",        { envToken: T, fileToken: F, isInteractive: true },                ""],
      ["CI(비대화형) → env 탈출구 유지",      { envToken: T, fileToken: F, isInteractive: false },               T],
      ["프로비저닝(파일 없음) → env 탈출구",  { envToken: T, fileToken: "", isInteractive: true },               T],  // docker run -t 등 pty 붙은 컨테이너
      ["파일만 있고 env 없음 → 브라우저",     { envToken: "", fileToken: F, isInteractive: true },               ""],
      // #5650 — 앱 전용 --use-env-token: 이벤트 모드는 interactive()=참이라, 파일이 있으면 env 를 버리고 브라우저를 또 열었다.
      ["--use-env-token: 파일+대화형이어도 env", { envToken: T, fileToken: F, isInteractive: true, useEnvToken: true }, T],
      ["--use-env-token: env 비면 \"\"(호출부가 죽는다)", { envToken: "", fileToken: F, isInteractive: true, useEnvToken: true }, ""],
    ];
    const bads = cases.filter(([, input, want]) => loginEscapeToken(input) !== want)
      .map(([why, input, want]) => `${why}: got=${JSON.stringify(loginEscapeToken(input))} want=${JSON.stringify(want)}`);
    check("⑲ #916 — 로그인 탈출구 분기표(--token > 파일없음 > 비대화형 > 브라우저)", bads.length === 0, bads.join(" | "));
  }

  // ⑳ onboarding — `lively onboarding` 은 claude 를 초기 프롬프트로 소환한다(설치 제안·수동 재실행 공용 진입).
  //   --print 는 실제로 안 띄우고 실행할 명령만 낸다 → gateway·token·claude 없이 순수 검증(winArg 계열과 동류).
  {
    // say() 는 stderr 로 간다(stdout 은 --json 등 기계출력 전용) — resume --print 와 동일 관례.
    const r = await pExecFile(process.execPath, [CLI, "onboarding", "--print"]);
    check('⑳ onboarding --print — claude "온보딩 도와줘" 로 소환', r.stderr.includes('claude "온보딩 도와줘"'), JSON.stringify(r.stderr));
    const r2 = await pExecFile(process.execPath, [CLI, "onboarding", "메모리만", "정리", "--print"]);
    check("⑳ onboarding — 초기 프롬프트 override", r2.stderr.includes('claude "메모리만 정리"'), JSON.stringify(r2.stderr));
  }

  // ㉑ 새 PC 의 첫 로그인 — 부트스트랩은 lively.mjs **한 파일만** 놓으므로 cmd-node.mjs 가 아직 없다(데스크톱 앱 setup 이 정확히 이 순서).
  //   옮길 노드(node-agent.env)도 없으면 «노드를 새 게이트웨이로 옮기지 못했습니다» 경고를 내지 않는다 — 처음 설치마다 앱에 노란 경고가 떴다(2026-10-23 실측).
  //   노드가 등록된 PC 라면 그 경고는 여전히 필요하다(다시 `lively node --daemon` 하라는 안내).
  {
    const bootDir = join(BOX, "boot-only");
    mkdirSync(bootDir, { recursive: true });
    writeFileSync(join(bootDir, "lively.mjs"), readFileSync(CLI));
    const loginFrom = async (h) => {
      const r = await pExecFile(process.execPath, [join(bootDir, "lively.mjs"), "login", "--gateway", GW, "--token", TOKEN], {
        env: {
          ...process.env, ...sandboxEnv({ home: h.home }),
          LIVELY_HOME: h.home, CLAUDE_CONFIG_DIR: join(h.home, ".claude"), PATH: pathWith(h.bin),
        },
        timeout: 60000,
      });
      return r.stderr;
    };
    const fresh = newHome("h-boot-fresh");
    const errFresh = await loginFrom(fresh);
    check("㉑ 새 PC 첫 로그인(cmd-node.mjs 없음 · 노드 없음) — 노드 경고 없음",
      !errFresh.includes("노드를 새 게이트웨이로 옮기지 못했습니다") && existsSync(join(fresh.home, ".lively", "token")), errFresh.slice(-300));
    const withNode = newHome("h-boot-node");
    mkdirSync(join(withNode.home, ".lively"), { recursive: true });
    writeFileSync(join(withNode.home, ".lively", "node-agent.env"), "LIVELY_NODE_ID=n-test\n");
    const errNode = await loginFrom(withNode);
    check("㉑ 노드가 등록된 PC(cmd-node.mjs 없음) — 노드 경고는 그대로 낸다",
      errNode.includes("노드를 새 게이트웨이로 옮기지 못했습니다"), errNode.slice(-300));
  }

  // ㉒ #6220 — 고르지 않은 설치는 어떤 AI 도구도 깔지 않는다(상민 2026-12-14 «디폴트로 하네스 그냥 깔지말고,
  //   가져오기에서 클로드 누르면 그때 클로드코드 깔게»). 종전엔 이 PC 에 AI 도구가 하나도 없으면 Claude Code 를 깔았고
  //   (터미널 한 줄 → `lively setup` 이 Node · 명령어와 함께 Claude Code 까지), 서버의 옛 온보딩 진행에 AI 가 적혀 있으면(aiHarness)
  //   그것을 깔았다. 이제 고른 것(--harness · LIVELY_INSTALL_HARNESS)만 깐다.
  //   ⚠ 닫힌 PATH — 이 컴퓨터에 깔린 진짜 claude 가 잡히면 «하나도 없다» 가 성립하지 않아 공허하게 통과한다.
  //   단언은 부작용으로 한다: 이벤트의 도구 설치 걸음(harness-install:*) · 서버 welcome 요청 수 · 키트 파일.
  //   도구 설치 걸음(start)은 공급사 설치기를 띄우기 **전에** 나간다 — 시험 모드(HostEffects sandbox)는 sh · PowerShell 을 띄우지 못하게
  //   막으므로(회귀가 생겨도 진짜 설치기를 내려받지 않는다) «깔려고 했나» 는 이 걸음으로 본다. 스텁 curl 은 그 막음이 꺼진 판(사람이 손으로
  //   돌림)에서도 내려받지 않게 하는 두 번째 울타리다.
  {
    const mk = (name) => {
      const home = join(BOX, name), bin = join(home, "stub-bin"), curlLog = join(home, "curl-argv.log");
      mkdirSync(join(home, ".claude"), { recursive: true });
      writeStubBin(bin, "curl", [
        'import { appendFileSync } from "node:fs";',
        `appendFileSync(${JSON.stringify(curlLog)}, process.argv.slice(2).join(" ") + "\\n");`,
        "process.exit(22);",
      ].join("\n"));
      return { home, bin, curled: () => (existsSync(curlLog) ? readFileSync(curlLog, "utf8").trim() : "") };
    };
    const events = (out) => out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const toolSteps = (ev) => ev.filter((e) => e.t === "step" && String(e.id || "").startsWith("harness-install:")).map((e) => `${e.id}:${e.status}`);
    const closed = (h, extra = {}) => ({ env: { PATH: closedPath(h.bin), ...extra } });
    //  사람이 신고한 그 길 — 온보딩 기록도 없고 AI 도구도 없는 새 PC(종전 CLI 는 여기서 Claude Code 를 깔았다).
    {
      const n = mk("h-6220-fresh");
      await lively(n, ["login", "--gateway", GW, "--token", TOKEN], closed(n));
      const rn = await lively(n, ["install", "--yes", "--json-events"], closed(n));
      const evn = events(rn.out);
      check("㉒ #6220 — 새 PC(온보딩 기록 없음 · AI 도구 0)의 설치가 Claude Code 를 깔지 않는다",
        rn.code === 0 && toolSteps(evn).length === 0 && !n.curled(), `code=${rn.code} steps=${JSON.stringify(toolSteps(evn))} err=${rn.err.slice(-300)}`);
    }
    //  옛 온보딩 진행 — codex 를 골랐다고 적혀 있다(종전 CLI 는 이걸 읽어 codex 를 깔았다).
    serving.welcome = { done: false, progress: { scene: "ai", state: { aiHarness: "codex" } } };
    serving.welcomeHits = 0;
    try {
      const h = mk("h-6220-none");
      await lively(h, ["login", "--gateway", GW, "--token", TOKEN], closed(h));
      const before = serving.welcomeHits;
      const r = await lively(h, ["install", "--yes", "--json-events"], closed(h));
      const ev = events(r.out);
      check("㉒ #6220 — 고르지 않았고 AI 도구가 하나도 없어도 깔지 않는다(설치 걸음 0 · 설치기 호출 0)",
        r.code === 0 && ev.some((e) => e.t === "end" && e.ok) && toolSteps(ev).length === 0 && !h.curled(),
        `code=${r.code} steps=${JSON.stringify(toolSteps(ev))} curl=${h.curled()} err=${r.err.slice(-300)}`);
      check("㉒ #6220 — 서버의 옛 온보딩 선택(aiHarness)을 묻지 않는다", serving.welcomeHits === before, `welcome 요청 ${serving.welcomeHits - before}번`);
      check("㉒ #6220 — 키트(공용 파일)는 그대로 깔린다", existsSync(join(h.home, ".lively", "hooks", "session-preload.mjs")), r.err.slice(-300));
      check("㉒ #6220 — 끝 안내가 AI 도구를 까는 명령을 준다", r.err.includes("lively install --harness claude"), r.err.slice(-400));
      //  대조(관측 장치 배선) — 고르면(부트스트랩 한 줄의 LIVELY_INSTALL_HARNESS) 그대로 깔려고 한다. 위의 «0» 이 장치가 죽어서가 아님을 보인다.
      const p = mk("h-6220-picked");
      await lively(p, ["login", "--gateway", GW, "--token", TOKEN], closed(p));
      const rp = await lively(p, ["install", "--yes", "--json-events"], closed(p, { LIVELY_INSTALL_HARNESS: "claude" }));
      const evp = events(rp.out);
      check("㉒ 대조 — LIVELY_INSTALL_HARNESS=claude 면 Claude Code 를 깔려고 한다(설치 걸음이 나간다)",
        toolSteps(evp).includes("harness-install:claude:start"), `steps=${JSON.stringify(toolSteps(evp))} err=${rp.err.slice(-300)}`);
    } finally {
      serving.welcome = null;
    }
  }

  // ㉓ #6252 — `lively status --json` · `lively workspace` 가 노드가 **도는지** 잰다. 노드 모듈(cmd-node.mjs)의 호스트 효과는 기본이
  //   «막힘» 이라 이 CLI 의 것을 넘겨야 프로세스를 잰다 — 종전(2026-08-24 #320 부터)엔 넘기지 않아 잴 때마다 막혀 «도는가» 가 늘
  //   모름(null), 윈도우 «상시화» 가 늘 거짓이었다(데스크톱 e2e N3 가 찾았다). 데스크톱 앱이 이 값을 폴링해 노드 상태를 그린다.
  //   단언은 부작용으로 — 스텁 pgrep 이 **불렸나**(argv 로그) · 그 답이 status 에 실렸나. 시험 모드(HostEffects sandbox)는 임시 폴더 안의
  //   실행 파일만 띄우게 하므로 스텁은 그대로 돈다. ⚠ POSIX 전용(윈도우의 잼은 PowerShell · 작업 스케줄러 — 데스크톱 e2e N3 가 본다).
  if (process.platform !== "win32") {
    const mkNode = (name, running) => {
      const home = join(BOX, name), bin = join(home, "stub-bin"), log = join(home, "pgrep-argv.log");
      mkdirSync(join(home, ".claude"), { recursive: true });
      mkdirSync(join(home, ".lively"), { recursive: true });
      writeFileSync(join(home, ".lively", "node-agent.env"), `LIVELY_GATEWAY_URL=${GW}\nLIVELY_NODE_ID=e2e-node\n`);
      writeStubBin(bin, "pgrep", [
        'import { appendFileSync } from "node:fs";',
        `appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");`,
        running ? 'console.log("4242"); process.exit(0);' : "process.exit(1);",
      ].join("\n"));
      return { home, bin, probed: () => (existsSync(log) ? readFileSync(log, "utf8").trim() : "") };
    };
    const nodeOf = (out) => { try { return JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1)).node || null; } catch { return null; } };
    const up = mkNode("h-6252-up", true), down = mkNode("h-6252-down", false);
    for (const h of [up, down]) await lively(h, ["login", "--gateway", GW, "--token", TOKEN]);
    //  로그인도 노드를 옮기며 같은 잼을 부른다(nodeRebindForGateway — 호스트 효과를 받는 길) — status 가 **스스로** 잰 것만 세려고 앞 줄 수를 적어 둔다.
    const lines = (h) => h.probed().split("\n").filter(Boolean);
    const before = lines(up).length;
    const su = await lively(up, ["status", "--json"]);
    const nu = nodeOf(su.out);
    check("㉓ #6252 — status --json: 노드 에이전트가 돌면 running:true(이 CLI 의 호스트 효과로 프로세스를 잰다)",
      nu && nu.registered === true && nu.id === "e2e-node" && nu.running === true, `node=${JSON.stringify(nu)} err=${su.err.slice(-300)}`);
    const mine = lines(up).slice(before);
    check("㉓ #6252 — status 가 스스로 잼을 돌렸다(스텁 pgrep 이 status 동안 그 인자로 불렸다)",
      mine.length >= 1 && mine.every((l) => l.startsWith("-f " + up.home.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&") + "/") && l.includes("/node-agent/agent\\.mjs")), `status 동안 pgrep argv=${JSON.stringify(mine)} (로그인 때 ${before}번)`);
    const sd = await lively(down, ["status", "--json"]);
    const nd = nodeOf(sd.out);
    check("㉓ #6252 — status --json: 노드 에이전트가 없으면 running:false(«모름» 이 아니다 — 잰 결과다)",
      nd && nd.registered === true && nd.running === false, `node=${JSON.stringify(nd)} err=${sd.err.slice(-300)}`);
    const wu = await lively(up, ["workspace"]);
    check("㉓ #6252 — lively workspace: 이 PC 노드가 «실행 중»(종전 «상태 모름»)", wu.code === 0 && /실행 중/.test(wu.out + wu.err) && !/상태 모름/.test(wu.out + wu.err), `code=${wu.code} ${(wu.out + wu.err).slice(-400)}`);
  } else {
    console.log("skip  ㉓ #6252 — 윈도우의 노드 잼(PowerShell · 작업 스케줄러)은 데스크톱 e2e N3 가 본다");
  }
} finally {
  close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
