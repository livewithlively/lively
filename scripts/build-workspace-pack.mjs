#!/usr/bin/env node
// 작업 폴더를 담고 푸는 단일 파일(#6704) — dist/node/workspace-pack-job.js 를 dist/workspace-pack.mjs 하나로 묶는다. 구성원마다 계정이 나뉜 중앙에서
//  게이트웨이가 이 글을 그대로 넘겨 그 사람의 계정이나 세션 컨테이너 안에서 돌린다(src/node/member-files.ts). 전제: tsc 가 먼저 돌았다.
//  그 자리에는 node 말고 아무것도 없다고 본다 — 실리는 모듈을 아래 목록으로 못 박는다(DB · 설정 · node_modules 가 딸려 오면 실패).
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { statSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = join(root, "dist", "workspace-pack.mjs");
const r = await build({
  absWorkingDir: root, entryPoints: ["dist/node/workspace-pack-job.js"], outfile,
  bundle: true, platform: "node", format: "esm", target: "node20", minify: true, logLevel: "warning", metafile: true,
});
const strays = Object.keys(r.metafile.inputs).filter((p) => !/^dist\/(?:node\/workspace-pack(?:-job)?|agent-runtime\/(?:folder-versions|file-digest)|util\/find-git|v6\/agents-md-rules|project\/worktree-lock)\.js$/.test(p));
if (strays.length) {
  console.error(`✗ 작업 폴더 묶음에 있으면 안 되는 모듈이 딸려 왔다:\n  ${strays.join("\n  ")}`);
  process.exit(1);
}
console.log(`✓ 작업 폴더 묶음: dist/workspace-pack.mjs (${(statSync(outfile).size / 1024).toFixed(0)} KiB)`);
