// 라이블리 CLI 실행파일 찾기 (#1541 T2) — 앱은 CLI 를 **감싸는** 물건이라 이걸 못 찾으면 아무것도 못 한다.
//
// ⚠ **순수함수로 뺀다**(kit/cli/cmd-node.mjs 의 muxCandidates 와 같은 이유): 플랫폼별 후보 목록은 그 플랫폼이
//  아니면 한 번도 실행되지 않는다. platform·env 를 인자로 받으면 mac 에서도 Windows 목록을 테스트로 못박을 수 있다.
//  경로 조립은 `win32.join` 을 써서 POSIX 에서 만들어도 진짜 Windows 구분자가 나오게 한다(`/` 가 섞이면 검증이 무의미).
//
// ⚠ **PATH 를 먼저 믿지 않는다.** GUI 앱은 로그인 셸을 거치지 않아 PATH 가 빈약하다 — macOS Finder 로 띄운
//  앱의 PATH 엔 `/usr/local/bin` 조차 없을 수 있고, 사용자가 `~/.lively/bin` 을 rc 에 추가했어도 GUI 앱은 그걸 못 본다.
//  그래서 **설치 규약이 정한 자리**(~/.lively/bin)를 1순위로 본다. 그게 곧 우리가 깐 자리이기도 하다.
import { win32 as pwin, posix as pposix } from "node:path";
import { CHANNEL, isProdChannel } from "./channel.mjs";

/** 셸 심의 파일명 — 윈도우는 `.cmd` 배치다(user-install.mjs 의 CLI_SHIM_CMD 와 같은 계약). */
export const cliShimName = (platform = process.platform) => (platform === "win32" ? "lively.cmd" : "lively");

/**
 * **어떻게 띄울 것인가** — 찾은 경로를 그대로 spawn 하면 Windows 에서 못 쓴다.
 *
 * ★ 실측(2026-08-11, 실기기): Windows 심은 `lively.cmd` **배치 파일**인데, Node 는 CVE-2024-27980 수정
 *  이후 `shell` 없이 `.cmd`/`.bat` 실행을 **거부한다** → `spawn EINVAL`. 즉 앱이 CLI 를 **한 번도** 못 불렀다.
 *  (스텁 spawn 으로 도는 단위테스트도, mac 에서 도는 실동작 검증도 이 층을 못 본다.)
 *
 * 해법으로 `shell: true` 를 켜면 게이트웨이 주소 같은 값이 cmd.exe 파서에 들어간다 — 이 앱의 원칙
 *  (argv 는 메인이 만든다·값을 셸 문자열에 넣지 않는다)과 어긋난다. 그래서 **셸을 아예 안 거친다**:
 *  심이 하는 일을 그대로 한다 — 번들 런타임 `node.exe` 로 `lib/lively.mjs` 를 직접 띄운다.
 *  (심은 `runtime` 아래 `node-…` 폴더 중 이름 역순 첫 번째의 `node.exe` 를 골라 `lib/lively.mjs` 를 넘긴다.)
 *
 * 번들 런타임이 없으면(=PATH 의 node 로 깔린 PC) 마지막 수단으로 심 + shell 을 쓴다. 그 경우에도 값은
 *  이미 ipc-contract 의 게이트웨이 검사(셸 메타문자 전량 거부)를 통과한 것만 들어간다.
 *
 * @param {object} o
 * @param {string} o.cliPath      locateCli 결과(심 경로)
 * @param {string} o.livelyDir    `<home>/.lively`
 * @param {(p:string)=>boolean} o.exists
 * @param {(d:string)=>string[]} o.readdir  디렉터리 나열(없으면 [] 를 돌려줄 것)
 * @param {string} [o.platform]
 * @returns {{cmd:string,args:string[],shell:boolean,via:"runtime"|"shim"}}
 */
export function cliLaunchSpec(o) {
  const platform = o.platform || process.platform;
  const args = Array.isArray(o.args) ? o.args : [];
  if (platform !== "win32") return { cmd: o.cliPath, args, shell: false, via: "shim" };

  const p = pwin;
  const entry = o.livelyDir ? p.join(o.livelyDir, "lib", "lively.mjs") : "";
  if (entry && o.exists(entry)) {
    // 번들 런타임 중 **최신**을 고른다 — 심의 `dir /b /ad /o-n`(이름 역순)과 같은 규칙이라 둘이 안 갈린다.
    let names = [];
    try { names = o.readdir(p.join(o.livelyDir, "runtime")) || []; } catch { names = []; }
    const dirs = names.filter((n) => /^node-/.test(n)).sort().reverse();
    for (const d of dirs) {
      const node = p.join(o.livelyDir, "runtime", d, "node.exe");
      if (o.exists(node)) return { cmd: node, args: [entry, ...args], shell: false, via: "runtime" };
    }
  }
  // 폴백 — 심을 셸로 띄운다(그 자체가 `.cmd` 라 shell 없이는 EINVAL 이다).
  return { cmd: o.cliPath, args, shell: true, via: "shim" };
}

/**
 * 실행파일 후보 — **앞이 우선**. 존재 확인은 호출자가 한다(순수 유지).
 *
 * `LIVELY_CLI` 가 있으면 그것만 본다: 개발·테스트가 특정 빌드를 정확히 지목할 수 있어야 하고,
 * 그 의도를 아래 폴백들이 덮어써서는 안 된다.
 *
 * 운영 아닌 채널(시험용 번들 #6074)은 **자기 홈의 CLI 하나만** 본다 — 홈은 `LIVELY_HOME`(운영 라이블리에 묶인 계정에서 main 이
 *  뜰 때 넣는다 · channel.mjs channelHomeEnv), 없으면 진짜 홈(깨끗한 계정 — 운영 앱과 똑같이 돈다). 아래 폴백 자리의 CLI 는 운영
 *  것이라 집으면 안 된다: 그 심은 `LIVELY_HOME` 아래의 lib 을 띄우려다 죽고, 앱은 그걸 «있는 CLI» 로 믿어 자기 것을 받지 않는다.
 *  ⚠ 그래서 이 함수는 기본 인자(process.env)로만 부른다 — 홈을 돌린 판에서 env 를 빠뜨리면 진짜 홈(운영)의 CLI 를 본다(channel.test W1).
 */
export function cliCandidates(platform = process.platform, env = process.env, channel = CHANNEL) {
  const explicit = String(env.LIVELY_CLI || "").trim();
  if (explicit) return [explicit];
  const win = platform === "win32";
  const p = win ? pwin : pposix;
  const own = !isProdChannel(channel);
  const osHome = (win ? env.USERPROFILE : env.HOME) || "";
  const home = env.LIVELY_HOME || osHome || "";
  const shim = cliShimName(platform);
  const out = [];
  if (home) out.push(p.join(home, ".lively", "bin", shim));   // 설치 규약이 정한 자리(1순위)
  if (own) return out;
  if (win) {
    const local = env.LOCALAPPDATA || (home ? pwin.join(home, "AppData", "Local") : "");
    if (local) out.push(pwin.join(local, "Programs", "lively", shim));
  } else {
    if (home) out.push(p.join(home, ".local", "bin", shim));
    out.push("/usr/local/bin/" + shim, "/opt/homebrew/bin/" + shim);
  }
  return out;
}

/**
 * 후보 중 **실제로 있는** 첫 경로. 없으면 null.
 * `exists` 를 주입받는다 — 파일시스템 없이 목록·순서를 검증하기 위해서다.
 */
export function locateCli(exists, platform = process.platform, env = process.env, channel = CHANNEL) {
  for (const c of cliCandidates(platform, env, channel)) { if (exists(c)) return c; }
  return null;
}

/**
 * 부트스트랩 한 줄 — 게이트웨이가 실제로 서빙하는 경로다(src/web.ts: `/cli`=sh · `/cli.ps1`=PowerShell).
 * ⚠ 웹 관리화면이 사람에게 주는 문구(public/app/admin-install.js)와 **같은 URL** 이어야 한다.
 *  앱이 다른 주소를 안내하면 사람은 404 를 받고, 우리는 그걸 영영 모른다.
 */
export function bootstrapOneLiner(gatewayUrl, platform = process.platform) {
  const gw = String(gatewayUrl || "").replace(/\/+$/, "");
  if (!gw) return null;
  return platform === "win32" ? `irm ${gw}/cli.ps1 | iex` : `curl -fsSL ${gw}/cli | sh`;
}

/**
 * CLI 가 없을 때 사람에게 줄 안내 — 앱이 "실패했습니다"로 끝나지 않게 **다음 행동**을 준다.
 * 게이트웨이 주소를 알면 부트스트랩 한 줄을, 모르면 주소부터 물어야 한다고 말한다.
 */
export function cliMissingHelp(gatewayUrl, platform = process.platform) {
  const one = bootstrapOneLiner(gatewayUrl, platform);
  // ⚠ 주소를 모를 때 **주소를 물어서는 안 된다**(#3968). 매니지드 셀프서브에겐 그게 곧 닭-달걀이다 —
  //  주소는 로그인 후 화면 안에서만 보이는데, 로그인하려면 앱이 설치돼 있어야 한다. 주소 없이 시작되는
  //  문(클라우드 로그인)을 먼저 가리키고, 주소는 그게 실제로 필요한 쪽(자가호스팅)에만 권한다.
  if (!one) return "라이블리 CLI 를 찾지 못했습니다. [라이블리 클라우드로 로그인] 을 누르면 앱이 설치까지 진행합니다"
    + " — 회사에 직접 설치한 라이블리라면 «회사에 직접 설치했어요» 에 그 주소를 넣으세요.";
  return platform === "win32"
    ? `라이블리 CLI 가 아직 없습니다. PowerShell 에서 아래 한 줄을 실행한 뒤 앱을 다시 여세요:\n  ${one}`
    : `라이블리 CLI 가 아직 없습니다. 터미널에서 아래 한 줄을 실행한 뒤 앱을 다시 여세요:\n  ${one}`;
}
