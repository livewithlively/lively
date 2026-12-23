#!/usr/bin/env node
// Windows 부트스트랩(bootstrap.ps1) **실행 계약** 회귀테스트 (#1087).
//
//  이 파일의 ⑦⑧(실제 PowerShell 실행)은 POSIX 박스에선 돌지 않는다(PowerShell 부재). 짝인 bootstrap-node-gate.test.mjs 는
//  win32 에서 skip 하므로 bootstrap.ps1 의 자동 검증은 **0 이었고**, 그래서 아래 두 사고가 배포까지 갔다:
//    ① `exit` 로 중단 → `irm | iex` 는 사용자 세션에서 도니까 **사용자 창이 닫히고 에러가 증발**했다.
//       (실측: `iex 'Write-Host A; exit 3'` → A 만 찍히고 세션 종료. 사용자는 "갑자기 창이 닫혔다"만 안다.)
//    ② node 를 `-p 'x.split(".")[0]'` 로 불러 버전 판정 → PS 5.1 이 인자 안의 `"` 를 안 넘겨
//       node 가 `split(.)` 를 받고 SyntaxError → **멀쩡한 Node 를 '못 씀'으로 판정**(v22.15.0 실측).
//       매 실행 30MB 재다운로드 + "Node 20 미만" 이라는 거짓 안내.
//
//  → 레포 관례(lively.test.mjs ⑪ 심 동일성 = 정적 비교)를 따라 **언어 수준 제약을 텍스트로 못박는다.**
//    실행 검증이 불가능한 표면에서 이게 유일하게 가능한 방어선이다.
//  실행: node kit/cli/bootstrap-windows.test.mjs

import { readFileSync, existsSync } from "node:fs";
import { join, delimiter } from "node:path";
// ⚠ 절대경로 동적 import 는 반드시 file:// URL 로 — 윈도우는 "d:" 를 프로토콜로 읽는다(#1510)
import { fileURLToPath, pathToFileURL } from "node:url";
import { WIN, writeStubBin } from "../testlib/os-sandbox.mjs";   // 스텁 node 는 윈도우에서도 실행 가능해야 한다(#1510)

let pass = 0, fail = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const bad = (name, why) => { fail++; console.error(`FAIL ${name} — ${why}`); };
const check = (name, cond, why) => (cond ? ok(name) : bad(name, why || "조건 불만족"));

const HERE = join(fileURLToPath(import.meta.url), "..");
const PS1 = readFileSync(join(HERE, "bootstrap.ps1"), "utf8");
const MJS = readFileSync(join(HERE, "lively.mjs"), "utf8");

// ── 주석·here-string 을 걷어낸 "실제 PowerShell 코드"만 남긴다 ────────────────
//  · here-string(@'…'@)은 .cmd 심 **본문**이다 — 그 안의 `exit /b` 는 cmd.exe 코드지 PowerShell 이 아니다.
//    (표 ④ 오탐 금지: 이걸 안 걷어내면 올바른 파일이 빨간불이 된다.)
//  · 주석은 이 사고를 설명하느라 `exit`·`split(".")` 같은 문구를 일부러 담고 있다 → 반드시 제외.
const ps1Code = PS1
  .replace(/@'\r?\n[\s\S]*?\r?\n'@/g, "\n<<HERESTRING>>\n")   // here-string 통째로
  .split("\n").map((l) => l.replace(/^\s*#.*$/, "")).join("\n"); // 줄 전체가 주석인 줄

// ① P1 — PowerShell `exit` 금지 (사용자 창이 닫힌다)
{
  const hits = ps1Code.split("\n")
    .map((l, i) => [i + 1, l])
    .filter(([, l]) => /(^|[;{}\s])exit(\s|$)/.test(l));
  check("① bootstrap.ps1 에 PowerShell `exit` 가 없다 (irm|iex = 사용자 세션 → 창이 닫힌다)",
    hits.length === 0,
    `발견: ${hits.map(([n, l]) => `${n}행 "${l.trim()}"`).join(" / ")} — 중단은 throw 또는 top-level return 으로`);
}

// ①-b 오탐 금지: .cmd 심 안의 `exit /b` 는 살아 있어야 한다(걷어내기가 과하면 계약이 헐거워진다)
check("① (오탐 금지) .cmd 심 본문의 `exit /b` 는 그대로 존재한다",
  /exit \/b/.test(PS1), "심 본문이 사라졌거나 here-string 추출이 어긋났다");

// ①-c 중단 수단이 실제로 배선돼 있는가 — 계약을 '금지'만 하고 대안이 없으면 다음 사람이 exit 로 돌아간다
check("① 중단 수단이 있다 — PipelineStoppedException",
  /PipelineStoppedException/.test(ps1Code), "Die 가 무엇으로 중단하는지 불명");

// ② P2 — node 를 eval(-p/-e)로 부르지 않는다
{
  const evals = ps1Code.split("\n").map((l, i) => [i + 1, l])
    .filter(([, l]) => /&\s*\$\w+\s+-[pe]\b/.test(l));
  check("② node 를 eval(-p/-e)로 부르지 않는다 (PS 5.1 이 인자 안의 \" 를 못 넘긴다)",
    evals.length === 0,
    `발견: ${evals.map(([n, l]) => `${n}행 "${l.trim()}"`).join(" / ")} — 버전 판정은 인자 없는 -v 로`);
}

// ③ P2 — 작은따옴표 리터럴 안에 `"` 가 없다 (그게 네이티브 인자로 나가면 벗겨진다)
{
  const hits = ps1Code.split("\n").map((l, i) => [i + 1, l])
    .filter(([, l]) => (l.match(/'[^']*'/g) || []).some((q) => q.includes('"')));
  check("③ 작은따옴표 리터럴에 큰따옴표가 없다 (PS 5.1 네이티브 인자 이스케이프 불가)",
    hits.length === 0,
    `발견: ${hits.map(([n, l]) => `${n}행 "${l.trim()}"`).join(" / ")}`);
}

// ④ P3 + 새 헬퍼 — 버전 판정이 `-v` 경로를 쓰고, 못 읽음을 '구버전'으로 단정하지 않는다
check("④ 버전 판정이 `node -v` 를 쓴다", /&\s*\$exe\s+-v\b/.test(ps1Code), "Get-NodeMajor 가 -v 로 읽지 않는다");
check("④ 판정 불가와 구버전을 구분해 안내한다", /버전 확인 실패/.test(PS1),
  "Say-OldSysNode 가 못 읽은 경우에도 '미만'이라 단정하고 있다");

// ⑤ mjs — 셸 재적용 안내가 플랫폼 분기다 (윈도우에 `source ~/.zshrc` 안내 금지)
{
  const code = MJS.split("\n").map((l) => l.replace(/^\s*\/\/.*$/, "")).join("\n"); // 줄 주석 제외
  const hard = code.split("\n").map((l, i) => [i + 1, l])
    .filter(([, l]) => /source ~\/\.zshrc/.test(l) && !/RELOAD_SHELL_HINT\s*=/.test(l));
  check("⑤ lively.mjs 에 `source ~/.zshrc` 하드코딩이 없다 (윈도우에서 실행 불가한 안내)",
    hard.length === 0,
    `발견: ${hard.map(([n]) => `${n}행`).join(" / ")} — RELOAD_SHELL_HINT 를 쓸 것`);
  check("⑤ 분기 상수가 윈도우 분기를 갖는다",
    /RELOAD_SHELL_HINT\s*=\s*WIN\s*\?/.test(code), "RELOAD_SHELL_HINT 가 플랫폼 분기가 아니다");
}

// ⑤-b mjs — **셸 경유 스폰은 명령까지 인용한다**(#1087: `C:\Program Files\nodejs\node.exe` 가 두 토막 났다)
//   Node 는 shell:true 에서 `[cmd, ...args]` 를 공백으로 이어 cmd.exe 에 넘길 뿐 **어느 쪽도 quote 하지 않는다.**
//   POSIX CI 에선 WIN=false 라 이 코드가 한 번도 실행되지 않으므로 순수함수로 직접 못박는다.
{
  // ⚠ 헬퍼가 없어도 **크래시로 죽지 않는다** — 한 섹션의 예외가 뒤 검사(⑥⑦⑧)를 통째로 가리면
  //   "몇 개가 통과했나"가 거짓이 되고, 진짜 회귀가 그 뒤에 숨는다.
  const { winSpawnArgs } = await import(pathToFileURL(join(HERE, "lively.mjs"))).catch(() => ({}));
  if (typeof winSpawnArgs !== "function") {
    bad("⑤-b 셸 스폰 인자 조립 헬퍼(winSpawnArgs)가 없다", "명령 인용이 호출부에 흩어져 있으면 또 빠뜨린다");
  } else {
    // 현장에서 죽은 바로 그 경로 — 인용이 빠지면 cmd.exe 가 'C:\Program' 을 명령으로 본다.
    const [c, a] = winSpawnArgs("C:\\Program Files\\nodejs\\node.exe", ["C:\\a b\\user-install.mjs", "--harness", "claude"]);
    check("⑤-b 공백 든 명령 경로가 인용된다 (안 하면 'C:\\Program' 으로 두 토막)",
      c === '"C:\\Program Files\\nodejs\\node.exe"', `got=${c}`);
    check("⑤-b 공백 든 인자도 인용된다",
      a[0] === '"C:\\a b\\user-install.mjs"', `got=${a[0]}`);
    check("⑤-b 평범한 명령·인자는 원형 보존(과잉 인용 금지)",
      winSpawnArgs("claude", ["mcp", "add"])[0] === "claude" && winSpawnArgs("claude", ["mcp"])[1][0] === "mcp",
      "불필요한 인용이 붙었다");
  }

  // 배선 — 셸 경유 스폰이 전부 이 헬퍼를 거치는가. 한 군데라도 raw 로 남으면 같은 버그가 되살아난다.
  //  ⚠ 창을 넉넉히 잡는다. 옵션 객체가 여러 줄이면 `shell: WIN` 이 스폰 줄에서 4~5줄 아래에 온다 —
  //   좁은 창으로는 **정작 이 버그가 난 run() 을 못 잡았다**(작성 중 실측). 검사가 진짜 지점을 덮는지
  //   fail-first 로 확인할 것: 수정 전 코드에서 run()·harness 스폰 **둘 다** 빨간불이어야 한다.
  //  ⚠ 창은 **다음 스폰 호출 앞에서 끊는다.** 안 그러면 shell 을 안 쓰는 스폰이 바로 아래 스폰의
  //   `shell: true` 를 삼켜 오탐이 난다(작성 중 실측: 1263행이 1271행 것에 걸렸다).
  const lines = MJS.split("\n");
  const isSpawn = (l) => /(spawnSync|spawn)\(/.test(l) && !/^\s*\/\//.test(l);
  const spawnLines = lines.map((l, i) => [i + 1, l]).filter(([, l]) => isSpawn(l));
  const raw = spawnLines.filter(([n], i) => {
    const end = Math.min(spawnLines[i + 1]?.[0] - 1 || lines.length, n + 9);
    const near = lines.slice(Math.max(0, n - 3), end).join("\n");
    return /shell:\s*(WIN|true)/.test(near) && !/winSpawnArgs/.test(near);
  });
  check("⑤-b 셸 경유 스폰이 전부 winSpawnArgs 를 거친다",
    raw.length === 0, `raw 스폰: ${raw.map(([n, l]) => `${n}행 "${l.trim()}"`).join(" / ")}`);
}

// ⑥ mjs — setup 은 토큰의 **존재**가 아니라 **수용 여부**로 로그인을 건너뛴다
check("⑥ cmdSetup 이 토큰 유효성을 확인한다 (존재만 보면 401 로 [1/3] 에서 죽는다)",
  /tokenAccepted\(gateway\(\), token\(\)\)/.test(MJS) && !/if \(token\(\) && gateway\(\)\) info\("이미 로그인/.test(MJS),
  "존재 검사(token() && gateway())로 되돌아갔다");

// ── 보너스: pwsh 가 있으면 **실제로 실행**한다 (없으면 조용히 건너뜀 — POSIX CI 가 정상 경로) ──
//  정적 단언은 "코드가 그렇게 생겼나"까지만 본다. pwsh 가 있는 곳에선 한 걸음 더 가서 **그렇게 동작하나**를 본다.
//  이 파일이 사고를 낸 근본 이유가 '실행 커버리지 0' 이었으므로, 실행할 수 있는 곳에선 반드시 실행한다.
{
  // ⚠ PATH 를 `:` 로 쪼개고 확장자 없이 찾으면 **윈도우에서 영영 못 찾는다**(구분자 `;` · pwsh.exe).
  //  그래서 정작 PowerShell 이 있는 유일한 곳(windows 러너)에서 ⑦⑧ 이 조용히 skip 됐다 — 이 파일이 사고를 낸
  //  근본 이유(실행 커버리지 0)가 CI 를 붙인 뒤에도 그대로였다는 뜻이다(#1510).
  const findExe = (name) => {
    const exts = WIN ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
    for (const d of (process.env.PATH || "").split(delimiter)) {
      for (const e of exts) { const p = join(d, name + e); if (existsSync(p)) return p; }
    }
    return null;
  };
  const pwsh = findExe("pwsh") || (WIN ? findExe("powershell") : null);
  if (!pwsh) console.log("skip ⑦⑧ 실제 PowerShell 실행 검사 — pwsh 없음(PowerShell 미설치 박스 정상)");
  else {
    const { spawnSync } = await import("node:child_process");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const ps1Path = join(HERE, "bootstrap.ps1");

    // ⑦ 파서 통과 — BOM·따옴표·괄호 등 문법 사고 전반의 그물
    const parse = `$e=$null;$t=$null;[System.Management.Automation.Language.Parser]::ParseInput((Get-Content -Raw -Encoding UTF8 '${ps1Path}'),[ref]$t,[ref]$e)|Out-Null;$e.Count`;
    const pr = spawnSync(pwsh, ["-NoProfile", "-Command", parse], { encoding: "utf8" });
    check("⑦ PowerShell 파서 통과(파스 에러 0)", pr.stdout.trim() === "0", `에러 ${pr.stdout.trim()}건 / ${pr.stderr}`);

    // ⑧ 버전 게이트를 **실제 코드 그대로** 떼어내 스텁 node 로 돌린다(사본 재작성 아님 — 드리프트 불가).
    //   ⚠ 경계값 행(정확히 최소 major)을 반드시 포함한다 — `>` vs `>=` 오프바이원은 그 행이 없으면 안 잡힌다.
    //   ⚠ "판정 자체가 실패하는 node" 행도 포함 — #1087 이 정확히 그 경로였다(그때는 '구버전'으로 오분류됐다).
    const box = mkdtempSync(join(tmpdir(), "lively-nodegate-"));
    // 스텁 node — `& $exe -v` 로 불린다. sh 스크립트로 쓰면 윈도우에서 실행이 안 돼 **모든 케이스가 False** 가
    //  되고, 판정 로직이 아니라 스텁이 틀린 탓에 빨간불이 난다(#1510). 런처를 플랫폼별로 낸다.
    const stub = (name, ver) => writeStubBin(box, name, ver
      ? `if (process.argv[2] === "-v") { console.log(${JSON.stringify(ver)}); process.exit(0); }\nprocess.exit(1);`
      : 'console.error("boom");\nprocess.exit(1);');
    const cases = [
      ["v24.18.0 (현장 실측 — 옛 코드가 '20 미만'이라 오판한 바로 그 버전)", stub("n-new", "v24.18.0"), "True"],
      ["v16.20.2 (진짜 구버전)", stub("n-old", "v16.20.2"), "False"],
      ["v20.0.0 (경계 = 정확히 최소)", stub("n-exact", "v20.0.0"), "True"],
      ["버전을 못 내놓는 node", stub("n-broken", null), "False"],
      ["존재하지 않는 경로", join(box, "n-missing"), "False"],
      //  #6707 — 윈도우 11 24H2 부터 파일의 볼륨 번호를 0 으로 주는 판(libuv 1.49.0~1.50.x). 줄마다 앞뒤 경계를 함께 본다.
      ...[["22.11.0", "True"], ["22.12.0", "False"], ["22.16.0", "False"], ["22.17.0", "True"], ["23.0.0", "True"], ["23.1.0", "False"], ["23.11.1", "False"],
        ["24.0.0", "False"], ["24.1.0", "False"], ["24.2.0", "True"], ["20.20.2", "True"], ["25.0.0", "True"]].map(([v, want]) => [`v${v} (볼륨 번호 결함의 경계)`, stub(`n-${v}`, `v${v}`), want]),
    ];
    const driver = join(box, "drive.ps1");
    writeFileSync(driver, [
      `$src = Get-Content -Raw -Encoding UTF8 '${ps1Path}'`,
      // 부트스트랩에서 판정 함수 2개만 떼어내 **그대로** 실행한다.
      `$fn = [regex]::Match($src, '(?ms)^function Get-NodeVersion.*?^\\}\\r?\\n(?:.*?)^function Test-NodeUsable.*?^\\}')`,
      `if (-not $fn.Success) { Write-Output 'EXTRACT_FAIL'; exit 0 }`,
      `$NODE_MIN_MAJOR = 20`,
      `Invoke-Expression $fn.Value`,
      `foreach ($p in $args) { Write-Output ([string](Test-NodeUsable $p)) }`,
    ].join("\n"));
    const dr = spawnSync(pwsh, ["-NoProfile", "-File", driver, ...cases.map((c) => c[1])], { encoding: "utf8" });
    const got = dr.stdout.trim().split(/\r?\n/);
    check("⑧ 판정 함수 추출 성공(구조가 안 바뀌었다)", got[0] !== "EXTRACT_FAIL", "Get-NodeVersion/Test-NodeUsable 를 못 찾음 — 테스트가 공허해진다");
    cases.forEach(([name, , want], i) => {
      check(`⑧ ${name} → usable=${want}`, got[i] === want, `got=${got[i] ?? "(무응답)"} / ${dr.stderr}`);
    });
  }
}

// ⑧-b (#6707) 버전 목록을 읽지 못했을 때 받는 고정 판이 못 쓰는 판이면, 깔자마자 «못 쓴다» 고 판정해 설치할 때마다 다시 받는다. 두 스크립트의 값도 같다.
{
  const num = (v) => v.split(".").map(Number), cmp = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
  const bad = [...(PS1.match(/^\$NODE_BAD = @\((.*)\)\r?$/m)?.[1] ?? "").matchAll(/@\("([\d.]+)", "([\d.]+)"\)/g)].map((m) => [m[1], m[2]]);
  const ps = PS1.match(/\$fallback = "v([\d.]+)"/)?.[1] ?? "", sh = readFileSync(join(HERE, "bootstrap.sh"), "utf8").match(/^NODE_FALLBACK="v([\d.]+)"/m)?.[1] ?? "";
  check("⑧-b 못 쓰는 판의 표를 읽었다", bad.length === 3, JSON.stringify(bad));
  check("⑧-b 고정 판은 못 쓰는 판이 아니다", !!ps && bad.every(([a, b]) => cmp(ps, a) < 0 || cmp(ps, b) > 0), `fallback=${ps}`);
  check("⑧-b 고정 판은 두 스크립트가 같다", ps === sh, `ps1=${ps} sh=${sh}`);
}

// ⑨ (#6074) 홈을 돌린 설치(LIVELY_HOME)는 이 PC 사용자의 PATH 를 바꾸지 않는다. 시험 샌드박스 · 운영 계정 옆에 따로 둔
//  시험용 데스크톱 앱(desktop/main/channel.mjs)의 홈이다 — 그 bin 을 사용자 PATH 에 넣으면 운영 CLI 보다 앞에 서고, 홈을
//  지운 뒤에도 남는다(#2172 의 죽은 임시홈과 같은 꼴). 이번 창 PATH 에는 두 경우 모두 넣는다(이어서 부르는 CLI 용).
{
  const code = PS1.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join("\n");
  //  ⚠ 분기는 PATH 배선 자리에서 찾는다 — 스크립트 앞(홈 정하기 · $LVH)에도 같은 글자의 if 가 있다.
  const bin = code.indexOf('$binDir = Join-Path $LV "bin"');
  const guard = bin >= 0 ? code.indexOf("if ($env:LIVELY_HOME) {", bin) : -1;
  const orElse = guard >= 0 ? code.indexOf("} else {", guard) : -1;
  const write = code.indexOf('[Environment]::SetEnvironmentVariable("PATH", $newPath, "User")');
  const session = code.indexOf('$env:PATH = "$binDir;$env:PATH"');
  check("⑨ 홈을 돌린 설치는 사용자 PATH 를 쓰지 않는다 — 쓰기는 PATH 배선 자리의 LIVELY_HOME 분기 else 안에만",
    bin >= 0 && guard > bin && orElse > guard && write > orElse && write < session && !code.slice(guard, orElse).includes("SetEnvironmentVariable"),
    `bin=${bin} guard=${guard} else=${orElse} write=${write} session=${session}`);
  check("⑨ 사용자 PATH 를 쓰는 자리는 하나뿐", code.split('SetEnvironmentVariable("PATH"').length - 1 === 1, "PATH 를 쓰는 자리가 늘었다");
  check("⑨ 이번 창 PATH 는 분기 뒤에서 두 경우 모두 넣는다", session > write && guard > 0 && session > guard, `guard=${guard} session=${session}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
