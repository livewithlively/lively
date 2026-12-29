// 테스트용 크로스플랫폼 샌드박스 헬퍼 (#1510) — 배포 번들에 안 들어간다(테스트 전용).
//
// 왜 이 파일이 생겼나 — 2026-08-04 windows-latest CI 첫 실행에서 kit 테스트 33건 중 18건이 깨졌고,
//  그중 상당수가 **테스트가 격리를 만드는 방식**에 POSIX 를 가정한 것이었다. 두 가지가 반복됐다:
//
//   ① `env: { HOME, TMPDIR }` 로 홈·임시폴더를 돌린다 → 윈도우에선 **아무 효과가 없다.**
//      node 의 os.homedir() 는 윈도우에서 USERPROFILE 을, os.tmpdir() 는 TEMP/TMP 를 본다.
//      결과가 '테스트 실패'로만 보였지만 실제로는 더 나쁘다 — 훅이 **실행하는 사람의 진짜 홈과
//      진짜 임시폴더**에 파일을 쓴다(샌드박스 탈출). 게다가 케이스들이 같은 실디렉터리를 공유하게 되어
//      앞 케이스가 남긴 상태가 뒤 케이스의 판정을 바꾼다(work-flag-lifecycle 스로틀 오판이 그 경우).
//
//   ② PATH 앞에 `#!/bin/sh` 스텁을 두어 외부 명령(claude·git…)을 가로챈다 → 윈도우에선 그 파일이
//      **실행 가능하지 않다.** 가로채기가 조용히 실패하고 진짜 명령이 불리거나(실기기 오염) 아무것도
//      안 불려 테스트가 "스텁 호출 0건"만 본다. PATH 구분자도 `:` 가 아니라 `;` 다.
//
//  두 관례를 여기 한 곳에 못박아, 다음 테스트가 같은 함정을 다시 열지 않게 한다.
import { writeFileSync, readFileSync, readdirSync, chmodSync, mkdirSync, symlinkSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, delimiter, dirname } from "node:path";

export const WIN = process.platform === "win32";

// 라이블리 신원·게이트웨이 주소를 지우는 조각 — HOME/TMPDIR 격리와 **같은 종류의 탈출**이라 여기 함께 못박는다.
//  왜(2026-08-18 실측): 훅 테스트는 훅을 실제 프로세스로 띄우면서 `session_id: "s7"` 같은 가짜 id 를 넣는데,
//   env 를 통째로 물려받아 그 안의 LIVELY_TOKEN·LIVELY_SESSION_ID 가 **진짜**였다. 훅은 토큰을 `env → 파일` 순으로
//   읽고 게이트웨이 기본 주소가 http://localhost:8080 이라, 테스트 한 번이 dev 게이트웨이에 POST 해서 **살아 있는
//   세션 3개의 대화 매핑을 "s7" 로 덮었다**(웹 대화창의 이어읽기·정밀 복원이 깨진다).
//  ⚠ HOME 샌드박스로는 절대 못 막는다 — 훅은 라이블리가 띄운 pane(LIVELY_SESSION_ID)에선 env 를 파일보다 **우선**하고,
//   파일이 없으면 어디서든 env 로 폴백한다(#959, hooks/session-preload.mjs 의 우선순위 주석). 그래서 값을 비우는 것이
//   유일한 차단이고, 스텁 게이트웨이가 필요한 테스트는 이 조각 **뒤에** 자기 값을 세우면 된다(뒤 키가 이긴다).
export const offlineLivelyEnv = () => ({
  LIVELY_TOKEN: "", LIVELY_SESSION_ID: "", LIVELY_GATEWAY_URL: "", LIVELY_NODE_TOKEN: "",
  // #2457 — 세션 '종류'도 서버가 pane 에 실어 주는 신원이다. 훅의 사람/기계 판정이 이 값을 본다 — 비대화형 표식 다음으로 —
  //  (project-auto-bind.org-hook.mjs 의 isWorkSessionEnv), 상속되면 테스트가 세우려는 위탁 시나리오가
  //  통째로 성립하지 않는다. 실측: 라이블리 세션 안에서 돌리면 LIVELY_SESSION_KIND=human 이 상속돼
  //  «위탁 세션엔 주입하지 않는다» 단언 2건이 그 기계에서만 빨간불이었다(CI 는 이 값이 없어 초록).
  LIVELY_SESSION_KIND: "",
  // 세션별 자산 범위가 부모에게서 넘어오면 일반 세션 시험이 격리 자격 파일이나 상위 대화의 훅을 찾는다.
  LIVELY_ASSET_SCOPE: "", LIVELY_SESSION_ASSET_FILE: "",
  // #5016 — `lively run` 표식(LIVELY_RUN)과 어댑터가 싣는 세션 폴더(LIVELY_SESSION_DIR)도 기록 범위 판정을 바꾸는 신원이다.
  //  `lively run` 으로 띄운 세션 안에서 테스트를 돌리면 상속돼 «범위 밖» 시나리오가 통째로 «라이블리가 띄운 세션» 이 된다.
  LIVELY_RUN: "", LIVELY_SESSION_DIR: "",
  LIVELY_LINK_KEY: "", LIVELY_MACHINE_HOME: "", LIVELY_WORKSPACE: "", LIVELY_LINK_ADD: "", LIVELY_TARGET_GATEWAY: "",
  // `lively run <프로젝트#>` 가 싣는 프로젝트 번호 — 상속되면 «미연결 세션 → 새 프로젝트» 시나리오가 그 프로젝트에 붙이기로 바뀐다.
  LIVELY_RUN_PROJECT: "",
  // 하네스의 비대화형 표식도 같은 부류다 — `claude -p`·SDK 안에서 테스트를 돌리면 sdk-cli 가 상속돼
  //  사람 세션 시나리오가 통째로 기계로 판정된다(project-auto-bind.org-hook.mjs 의 isWorkSessionEnv 첫 줄).
  CLAUDE_CODE_ENTRYPOINT: "",
  // 파일 홈과 무관한 레지스트리 등 영속 호스트 효과 + 부모 셸의 allow 상속을 함께 차단한다.
  LIVELY_HOST_EFFECTS: "deny",
});

// 자식 프로세스의 os.homedir()/os.tmpdir() 를 **실제로** 샌드박스로 돌리는 env 조각.
//  플랫폼별 변수를 모두 세운다 — 분기해서 하나만 세우면 "이 테스트는 어느 쪽이더라"를 매번 다시 틀린다.
//  ⚠ 인프로세스(process.env 직접 대입)로 쓸 때도 이걸 통해야 한다 — 같은 이유로 HOME 만 대입하면 윈도우에서 샌다.
export function sandboxEnv({ home, tmp } = {}) {
  const e = { ...offlineLivelyEnv() };
  if (home) { e.HOME = home; e.USERPROFILE = home; }        // POSIX / 윈도우
  if (tmp) { e.TMPDIR = tmp; e.TEMP = tmp; e.TMP = tmp; }   // POSIX / 윈도우(TEMP 우선, TMP 폴백)
  return e;
}

// process.env 에 직접 샌드박스를 건다(인프로세스 테스트용). 되돌리는 함수를 돌려준다.
export function applySandboxEnv({ home, tmp } = {}) {
  const patch = sandboxEnv({ home, tmp });
  const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]));
  Object.assign(process.env, patch);
  return () => { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
}

// PATH 앞에 dir 을 붙인다(구분자 플랫폼별). base 를 빈 문자열로 주면 '닫힌 PATH'.
export function pathWith(dir, base = process.env.PATH) {
  return base ? `${dir}${delimiter}${base}` : String(dir);
}

// '닫힌 PATH' — 실제 하네스(claude·codex)가 **절대** 안 잡히도록 최소 시스템 경로만 남긴다.
//  ⚠ 윈도우에서 시스템 경로까지 지우면 안 된다: has() 가 쓰는 `where.exe` 와 shell:true 의 cmd.exe 가 거기 있다.
//   (사용자가 깐 하네스는 %USERPROFILE%·Program Files 쪽이라 아래 목록엔 안 들어온다.)
export function closedPath(dir) {
  if (!WIN) return [dir, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter);
  const root = process.env.SystemRoot || "C:\\Windows";
  return [dir, join(root, "System32"), root, join(root, "System32", "Wbem")].join(delimiter);
}

// node 하나만 든 폴더 — closedPath() 의 첫 칸에 쓴다. `dirname(process.execPath)` 를 그 칸에 넣으면 **그 폴더의 다른
//  실행 파일도 함께 잡힌다.** 중앙 박스(매니지드 세션 컨테이너)는 /usr/local/bin 에 node 와 claude·codex·grok·agy 를 함께 깔아,
//  «하네스 없는 기계» 를 만들려던 닫힌 PATH 가 거기선 하네스 넷을 다 보여 줬다(self-update 가 «새 하네스» 를 보고 재설치했다, #5029).
//  POSIX 는 링크 하나만 둔다. 윈도우는 링크에 권한이 필요하고 node 설치 폴더에 하네스가 같이 깔리지 않으므로 종전 그대로 둔다.
export function nodeOnlyDir(root) {
  if (WIN) return dirname(process.execPath);
  const dir = join(root, "node-only-bin");
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "node"))) symlinkSync(process.execPath, join(dir, "node"));
  return dir;
}

// 실 브라우저를 못 열게 하는 env 조각 — **lively CLI 를 프로세스로 띄우는 테스트는 반드시 얹는다.**
//  왜 PATH 로 안 되나: device-code 로그인은 승인 URL 을 `open`(darwin)·`cmd /c start`(win)·`xdg-open`(linux)
//   으로 띄우는데, 위 closedPath() 는 /usr/bin·System32 를 **일부러 남긴다**(where.exe·cmd.exe 가 거기 있다).
//   그래서 스텁을 심지 않는 한 진짜 `open` 이 잡히고, 테스트가 **실행하는 사람의 브라우저에** 픽스처 URL
//   탭을 띄운다(#1717 실측: `npm test` 한 번에 5개 — http://127.0.0.1/device?c=WXYZ-8899 등).
//   홈·임시폴더와 같은 종류의 샌드박스 탈출이라 같은 자리에 관례로 못박는다.
//  ⚠ 이건 '테스트 편의'가 아니라 격리다 — URL·코드는 CLI 가 화면에 먼저 찍으므로 안 열려도 로그인은 완주한다.
export const noBrowserEnv = () => ({ LIVELY_NO_BROWSER: "1" });

// 실행 가능한 스텁 명령을 만든다 — **로직은 JS 한 벌**로 쓰고 런처만 플랫폼별로 낸다.
//  종전처럼 스텁 본문을 sh 스크립트로 쓰면 윈도우 분량을 배치로 한 벌 더 써야 하고, 그 두 벌은 반드시 어긋난다.
//  jsBody 는 node 로 실행되는 ESM 소스이며 인자는 process.argv.slice(2) 로 받는다.
//  반환: **실행할 경로(런처)** — POSIX 는 `<dir>/<name>`, 윈도우는 `<dir>/<name>.cmd`.
//   PATH 에 얹어 이름으로 부를 거면 무시해도 되지만, 경로로 직접 넘길 땐(예: --harness <경로>) 이 값을 써야 한다.
export function writeStubBin(dir, name, jsBody) {
  mkdirSync(dir, { recursive: true });
  const impl = join(dir, `${name}.stub.mjs`);
  writeFileSync(impl, jsBody.endsWith("\n") ? jsBody : jsBody + "\n");
  if (WIN) {
    // cmd.exe 는 CRLF 를 기대한다(LF 만이면 라벨·괄호 블록이 어긋난다). 이건 생성물이라 .gitattributes 와 무관.
    const launcher = join(dir, `${name}.cmd`);
    writeFileSync(launcher, [
      "@echo off",
      `"${process.execPath}" "${impl}" %*`,
      "exit /b %errorlevel%",
      "",
    ].join("\r\n"));
    return launcher;
  }
  const launcher = join(dir, name);
  writeFileSync(launcher, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(impl)} "$@"\n`);
  chmodSync(launcher, 0o755);
  return launcher;
}

// 아무 일도 안 하고 성공하는 스텁(하네스를 PATH 에서 '가리기'만 할 때).
export const writeNoopBin = (dir, name) => writeStubBin(dir, name, "process.exit(0);");

// 번들(.tgz)을 node 로만 만든다(ustar + gzip) — 설치기가 그걸 tar 로 **푸는** 경로는 그대로 시험된다.
//  왜(2026-10-23 실측): windows-latest 이미지 20261018판부터 System32 tar.exe 가 **묶기**(`-cf`·`-czf`)에서
//   0xC0000005(접근 위반)로 죽어 kit 번들 시험 둘이 push 마다 깨졌다(20261007판은 통과). PATH 의 tar 도 같다.
//  윈도우 전용이다 — 맥 tar 는 풀 때 `._이름` 항목을 AppleDouble 메타데이터로 읽어, 시스템 tar 로 묶은 것과 결과가 다르다.
export function writeTgz(stage, tgz) {
  const blocks = [];
  const field = (buf, off, len, str) => { buf.write(str, off, Math.min(Buffer.byteLength(str), len), "utf8"); };
  const octal = (buf, off, len, n) => field(buf, off, len, n.toString(8).padStart(len - 1, "0") + "\0");
  const header = (name, size, dir) => {
    const h = Buffer.alloc(512);
    let prefix = "";
    if (Buffer.byteLength(name) > 100) { const cut = name.lastIndexOf("/", 154); prefix = name.slice(0, cut); name = name.slice(cut + 1); }
    field(h, 0, 100, name); octal(h, 100, 8, dir ? 0o755 : 0o644); octal(h, 108, 8, 0); octal(h, 116, 8, 0);
    octal(h, 124, 12, size); octal(h, 136, 12, Math.floor(Date.now() / 1000));
    h.fill(0x20, 148, 156); h[156] = dir ? 0x35 : 0x30; field(h, 257, 6, "ustar\0"); field(h, 263, 2, "00"); field(h, 345, 155, prefix);
    let sum = 0; for (const b of h) sum += b;
    field(h, 148, 8, sum.toString(8).padStart(6, "0") + "\0 ");
    return h;
  };
  const walk = (abs, rel) => {
    for (const e of readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name, a = join(abs, e.name);
      if (e.isDirectory()) { blocks.push(header(`./${r}/`, 0, true)); walk(a, r); continue; }
      const body = readFileSync(a);
      blocks.push(header(`./${r}`, body.length, false), body, Buffer.alloc((512 - (body.length % 512)) % 512));
    }
  };
  walk(stage, "");
  blocks.push(Buffer.alloc(1024));
  writeFileSync(tgz, gzipSync(Buffer.concat(blocks)));
}
