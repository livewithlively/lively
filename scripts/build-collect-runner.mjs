#!/usr/bin/env node
// 수집 러너 단일 파일(#5999) — dist/org/collect/direct/main.js 를 의존까지 한 파일(dist/collect-runner.mjs)로 묶는다. 노드 에이전트 번들
//  (build-node-agent.mjs)과 같은 길이고, dist/ 에 두므로 배포 이미지 · 릴리스에 따로 손대지 않고 실린다. 전제: tsc 가 먼저 돌았다.
//  이 파일은 샌드박스에 **혼자** 실려 구성원의 로그인을 쥐고 돈다 — 그래서 실리는 모듈을 좁게 지킨다(DB · 설정 · node_modules 가 딸려 오면 실패).
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { statSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = join(root, "dist", "collect-runner.mjs");
const r = await build({
  absWorkingDir: root, entryPoints: ["dist/org/collect/direct/main.js"], outfile,
  bundle: true, platform: "node", format: "esm", target: "node20", logLevel: "warning", metafile: true,
});
const ALLOWED = /^dist\/(org\/collect\/[a-z-]+|org\/collect\/direct\/[a-z-]+|connectors\/gmail-html)\.js$/;
const strays = Object.keys(r.metafile.inputs).filter((p) => !ALLOWED.test(p));
if (strays.length) {
  console.error(`✗ 수집 러너 묶음에 있으면 안 되는 모듈이 딸려 왔다:\n  ${strays.join("\n  ")}`);
  process.exit(1);
}
console.log(`✓ 수집 러너 묶음: dist/collect-runner.mjs (${(statSync(outfile).size / 1024).toFixed(0)} KiB · 모듈 ${Object.keys(r.metafile.inputs).length}개)`);
