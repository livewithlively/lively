#!/usr/bin/env node
// 작업 폴더 담기·되살리기 단일 파일(#6704) — dist/node/workspace-pack-cli.js 를 한 파일(dist/workspace-pack.mjs)로 묶는다. 수집 러너 번들
//  (build-collect-runner.mjs)과 같은 길이고, dist/ 에 두므로 배포 이미지 · 릴리스에 따로 손대지 않고 실린다. 전제: tsc 가 먼저 돌았다.
//  이 파일은 샌드박스와 노드에 **혼자** 실려 중앙 토큰을 쥐고 돈다 — 그래서 실리는 모듈을 둘로 못 박는다(DB · 설정 · node_modules 가 딸려 오면 실패).
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { statSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = join(root, "dist", "workspace-pack.mjs");
const r = await build({
  absWorkingDir: root, entryPoints: ["dist/node/workspace-pack-cli.js"], outfile,
  bundle: true, platform: "node", format: "esm", target: "node20", logLevel: "warning", metafile: true,
  // 모듈로 불러오면 아무 일도 하지 않는 파일이다. 묶음만 스스로 돈다.
  define: { WORKSPACE_PACK_MAIN: "true" },
});
const ALLOWED = /^dist\/node\/workspace-pack(?:-cli)?\.js$/;
const strays = Object.keys(r.metafile.inputs).filter((p) => !ALLOWED.test(p));
if (strays.length) {
  console.error(`✗ 작업 폴더 묶음에 있으면 안 되는 모듈이 딸려 왔다:\n  ${strays.join("\n  ")}`);
  process.exit(1);
}
console.log(`✓ 작업 폴더 묶음: dist/workspace-pack.mjs (${(statSync(outfile).size / 1024).toFixed(0)} KiB · 모듈 ${Object.keys(r.metafile.inputs).length}개)`);
