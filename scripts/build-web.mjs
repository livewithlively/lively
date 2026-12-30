#!/usr/bin/env node
// build:web — 웹 SPA(web/*.ts)를 컴파일해 서빙 디렉터리(public/app)에 **원자 교체**로 반영한다.
//
//  ⚠ 왜 tsc 를 public/app 에 바로 돌리지 않나 (#1760):
//   tsc 는 산출물을 파일 단위로 순차 기록한다 — 실측 21초에 걸쳐 초당 2~21개씩 쓴다. 그 동안
//   게이트웨이(src/web.ts serveStatic)는 재시작 없이 그 디렉터리를 그대로 서빙하므로, 그 창에
//   페이지를 연 사람은 **한 페이지 안에서 옛 모듈과 새 모듈을 섞어** 받는다. 모듈 하나가 옮겨간
//   심볼을 다른 모듈이 아직 옛 자리에서 import 하고 있으면 ESM 은 그 자리에서 죽고(export 불일치
//   SyntaxError) 화면이 통째로 하얗게 남는다. 실제 사고: v2/main.js(옛것)가 views.js(새것)에서
//   이미 project-view.ts 로 옮겨간 renderProject 를 import → dev.lvly.io 백지.
//
//  방법: tsc 는 build/web-app 에 incremental 로 쌓고(항상 같은 디렉터리라 .tsbuildinfo 와 짝이
//   어긋나지 않는다 — 스테이징을 세대별로 바꾸면 증분 빌드가 한 세대 뒤처진 산출물을 남긴다),
//   **빌드가 끝난 뒤에만** 그 결과를 public/app 으로 rename 스왑한다. 중간 상태는 서빙 경로에
//   존재조차 하지 않는다.
//
//  덤: 빌드가 실패하면 스왑을 건너뛴다 — 깨진 빌드가 돌아가던 화면을 내리지 않는다.
//
//  스왑 자체의 잔여 창(rename 2회 사이, 수 ms)은 서버·클라이언트가 덮는다 — src/web.ts 가
//  요청 ?v= 와 현재 assetVersion() 이 다르면 immutable 대신 no-store 로 응답하고(잘못 섞인
//  조합이 1년 캐시로 굳지 않는다), public/index.html 의 자가복구 스크립트가 모듈 로드 실패를
//  감지해 한 번 리로드한다(HTML 은 no-store 라 새 버전 스탬프를 받는다).
//  ⚠ 증분 빌드는 outDir 을 **정확히 유지해 주지 않는다**(#1830) — 사라진 소스의 산출물을 안 지우고,
//   산출물이 없어져도 기록만 보고 emit 을 건너뛴다. 그래서 tsc 전후로 두 가지를 직접 맞춘다:
//   ① 컴파일 전 — 기록(.tsbuildinfo)이 약속한 산출물이 실제로 다 있나. 없으면 기록을 버려 전량 재생성.
//   ② 컴파일 후 — 소스가 사라진 산출물(고아)을 지운다. 안 지우면 그대로 public/app 으로 실려 간다.
//   판정은 scripts/tsc-outdir.mjs(순수)가, 파일시스템·tsc 실행은 여기가 쥔다.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeclaration, missingOutputs, planOrphans } from "./tsc-outdir.mjs";
import { buildAppUi } from "./app-ui-build.mjs";
import { buildShareSheet } from "./build-share-sheet.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "build", "web-app"); // tsc 산출(incremental — .tsbuildinfo 와 고정 짝)
const LIVE = path.join(root, "public", "app"); // 서빙 경로(게이트웨이가 읽는 곳)
const NEXT = path.join(root, "public", ".app-next"); // 스왑 대기 — rename 이 원자적이려면 LIVE 와 같은 볼륨이어야 한다
const OLD = path.join(root, "public", ".app-old"); // 직전 세대(스왑 직후 삭제)

// tsc 를 node 로 직접 실행 — .bin 셸 래퍼(tsc/tsc.cmd)를 타지 않아 윈도우에서도 같은 경로다.
//  bin/tsc 는 typescript 의 exports 에 열려 있지 않아 서브패스로 resolve 되지 않는다 — 패키지
//  진입점(lib/typescript.js)을 짚고 거기서 올라간다.
const require = createRequire(import.meta.url);
//  #6122 — 웹 컴파일도 TypeScript 7(네이티브 · typescript-native 별칭)로 한다. 설정 읽기(아래 ts)는 라이브러리가 있는 5.x 그대로다
//   (7 패키지에는 JS 라이브러리 기능이 없다 — scripts/build-compiler.test.mjs 머리말).
const tsc = path.join(path.dirname(require.resolve("typescript-native/package.json")), "bin", "tsc");

// ── 소스 목록은 tsconfig 에게 묻는다 ─────────────────────────────────────────────────────────
//  include/exclude(standalone 제외 등)를 여기서 다시 구현하면 tsconfig 와 어긋난다 — tsc 자신의
//  파서로 **그 프로젝트가 실제로 컴파일할 파일**을 받아 정본으로 쓴다(컴파일은 하지 않는다).
const CONFIG = path.join(root, "web", "tsconfig.json");
const ts = require("typescript");
const cfg = ts.readConfigFile(CONFIG, ts.sys.readFile);
if (cfg.error) {
  console.error(`[build:web] web/tsconfig.json 을 읽지 못했다: ${ts.flattenDiagnosticMessageText(cfg.error.messageText, " ")}`);
  process.exit(1);
}
const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, path.dirname(CONFIG));
const ROOT_DIR = parsed.options.rootDir ? path.resolve(path.dirname(CONFIG), parsed.options.rootDir) : path.dirname(CONFIG);
const TSBUILDINFO = parsed.options.tsBuildInfoFile
  ? path.resolve(path.dirname(CONFIG), parsed.options.tsBuildInfoFile)
  : null;
const rel = (from, p) => path.relative(from, p).split(path.sep).join("/");
const SRC_RELS = parsed.fileNames
  .map((f) => rel(ROOT_DIR, f))
  .filter((f) => !f.startsWith("../") && !isDeclaration(f));   // rootDir 밖(lib 등)·선언파일은 산출물이 없다

/** outDir 안의 파일을 상대경로로 전부 훑는다(없으면 빈 배열). */
function listOut() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(rel(OUT, p));
    }
  };
  if (existsSync(OUT)) walk(OUT);
  return out;
}

// ① 컴파일 전 — 증분 기록이 약속한 산출물이 실제로 다 있나. 하나라도 없으면 그 기록은 거짓이다.
//    (outDir 을 손으로 지운 경우·일부만 사라진 경우 모두 여기서 걸린다. 종전엔 tsc 가 emit 을 건너뛰고
//     빈 디렉터리로 죽으면서 엉뚱하게 outDir **설정**을 의심하게 만들었다.)
if (TSBUILDINFO && existsSync(TSBUILDINFO)) {
  const missing = missingOutputs(SRC_RELS, listOut());
  if (missing.length) {
    rmSync(TSBUILDINFO, { force: true });
    console.log(`[build:web] 증분 기록이 산출물과 어긋난다(없는 산출물 ${missing.length}개, 예: ${missing[0]}) — 기록을 버리고 전량 재생성한다.`);
  }
}

//  셸을 짓고, 앱 화면(#6759 — apps/)은 타입만 본다. 서로 기다릴 것이 없어 함께 돌린다.
const tscRun = (project) => new Promise((done) => { spawn(process.execPath, [tsc, "-p", project], { cwd: root, stdio: "inherit" }).on("close", (status) => done(status ?? 1)); });
const status = Math.max(...await Promise.all([tscRun("web/tsconfig.json"), tscRun("apps/tsconfig.ui.json")]));
if (status !== 0) {
  console.error("[build:web] 컴파일 실패 — public/app 은 건드리지 않았다(돌아가던 화면 유지).");
  process.exit(status);
}
if (!existsSync(OUT)) {
  console.error(`[build:web] 컴파일은 끝났는데 산출물이 없다: ${OUT}`);
  console.error(`  증분 기록(${TSBUILDINFO ? path.relative(root, TSBUILDINFO) : ".tsbuildinfo"})이 남아 emit 을 건너뛴 경우가 대부분이다 — 그 파일을 지우고 다시 실행하라.`);
  process.exit(1);
}

// ② 컴파일 후 — 소스가 사라진 산출물(고아)을 지운다. 안 지우면 그대로 public/app 으로 실려 가
//    유령 모듈이 서빙되고, untracked 라 릴리스 게이트(git diff -- public/app)에도 안 걸린다.
{
  const orphans = planOrphans(listOut(), SRC_RELS);
  for (const o of orphans) rmSync(path.join(OUT, o), { force: true });
  pruneEmptyDirs(OUT);
  if (orphans.length) console.log(`[build:web] 소스가 사라진 산출물 ${orphans.length}개 정리: ${orphans.slice(0, 5).join(", ")}${orphans.length > 5 ? " …" : ""}`);
}

/** 고아를 지운 뒤 남은 빈 디렉터리를 걷어낸다(outDir 자신은 남긴다). */
function pruneEmptyDirs(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (!statSync(p).isDirectory()) continue;
    pruneEmptyDirs(p);
    if (readdirSync(p).length === 0) rmSync(p, { recursive: true, force: true });
  }
}

// ── 벤더 자산 — pdf.js (#762) ────────────────────────────────────────────────
//  자료 격자의 PDF 썸네일을 **첫 장 그림**으로 그린다. 크롬 내장 PDF 뷰어(프레임)는 플러그인 레이어라
//  우리 CSS·히트테스트 밖에서 제 도구모음을 띄워 격자를 뒤덮었다 — 그림으로 그리면 그 문제가 원천 소멸한다.
//  node_modules 에서 **빌드 때 복사**한다(정본은 package.json 의 핀 하나뿐 — 레포에 사본을 두지 않는다).
{
  //  호환판(legacy)을 싣는다(#7089) — 새 판은 Map.getOrInsertComputed 처럼 갓 나온 기능을 그대로 불러, 그것이 없는 브라우저에서는
  //   문서가 열리고도 그리기만 실패한다(흰 종이). 앱은 iOS 16 부터 돈다. 호환판은 같은 기능을 제가 채운다(두 파일 합쳐 약 110KB 크다).
  const src = path.join(root, "node_modules/pdfjs-dist/legacy/build");
  const dst = path.join(OUT, "vendor/pdfjs");
  const files = ["pdf.min.mjs", "pdf.worker.min.mjs"];
  if (files.every((f) => existsSync(path.join(src, f)))) {
    mkdirSync(dst, { recursive: true });
    for (const f of files) cpSync(path.join(src, f), path.join(dst, f));
    //  #7089 휴대폰 뷰어는 문서 전체를 이걸로 그린다 — 글꼴을 넣지 않은 한글 PDF 는 글자표(cmaps)가, 스캔본의 JPEG 2000 · JBIG2 그림은 wasm 이 있어야 보인다.
    //   pdf.js 가 그 문서를 만났을 때만 한 파일씩 받는다.
    const dirs = ["cmaps", "standard_fonts", "wasm", "iccs"];
    for (const d of dirs) cpSync(path.join(root, "node_modules/pdfjs-dist", d), path.join(dst, d), { recursive: true });
    console.log("[build:web] vendor/pdfjs 복사 완료 (" + [...files, ...dirs].join(", ") + ")");
  } else {
    //  ⚠ 조용히 넘어가지 않는다 — 없으면 PDF 썸네일만 안 뜨는데, 그건 «되던 게 안 된다»라 찾기 어렵다.
    console.error("[build:web] ⚠ pdfjs-dist 가 없다 — PDF 썸네일이 아이콘으로만 뜬다. `npm ci` 를 먼저 돌려라.");
  }
}

// ── 벤더 자산 — mermaid (#4685) ──────────────────────────────────────────────
//  본문 속 ```mermaid 를 그림으로 그린다(web/lib/mermaid.ts). 격리 프레임(불투명 오리진)이 **클래식 <script>** 로 싣는다 —
//  불투명 오리진 문서의 모듈 import 는 CORS 를 요구해 못 쓰므로, 한 파일짜리 판(mermaid.min.js · 전역 mermaid)을 쓴다.
//  정본은 package.json 의 핀 하나(devDependencies — 서버 런타임은 안 쓰고 빌드 때 여기서만 읽는다).
{
  const src = path.join(root, "node_modules/mermaid/dist/mermaid.min.js");
  const dst = path.join(OUT, "vendor/mermaid");
  if (existsSync(src)) {
    mkdirSync(dst, { recursive: true });
    cpSync(src, path.join(dst, "mermaid.min.js"));
    console.log("[build:web] vendor/mermaid 복사 완료 (mermaid.min.js)");
  } else {
    //  pdf.js 와 같은 자세 — 조용히 넘어가지 않는다. 없으면 그림 대신 코드와 «도구를 불러오지 못했다» 가 뜬다.
    console.error("[build:web] ⚠ mermaid 가 없다 — 본문의 ```mermaid 가 그림 대신 코드로 뜬다. `npm ci` 를 먼저 돌려라.");
  }
}

// 스왑: 준비(NEXT 채우기) → 교체(rename 2회) → 뒷정리. 교체 구간만 짧게 가져간다.
rmSync(NEXT, { recursive: true, force: true });
rmSync(OLD, { recursive: true, force: true });
mkdirSync(path.dirname(NEXT), { recursive: true });
cpSync(OUT, NEXT, { recursive: true });
const uiModules = await buildAppUi(path.join(root, "apps", "builtin"), path.join(NEXT, "apps"));   // tsc 산출물 자리(OUT)에 두면 위 ②가 고아로 본다
console.log(`[build:web] 화면 모듈 ${uiModules.length}개 (제품 앱 내부 화면·공용 화면 포함) ${uiModules.join(", ")}`);
//  #6565 휴대폰 공유 창의 묶음 — 실패하면 여기서 던져 스왑하지 않는다(돌아가던 화면 유지).
const share = await buildShareSheet({ root, compiled: OUT, app: NEXT });
console.log(`[build:web] 공유 창 묶음 app/share (처음 받는 JS ${share.js}개 ${Math.round(share.bytes / 1024)}KB · CSS ${Math.round(share.css / 1024)}KB)`);
if (existsSync(LIVE)) renameSync(LIVE, OLD);
renameSync(NEXT, LIVE);
rmSync(OLD, { recursive: true, force: true });
console.log(`[build:web] public/app 원자 교체 완료 (${path.relative(root, OUT)} → ${path.relative(root, LIVE)})`);
