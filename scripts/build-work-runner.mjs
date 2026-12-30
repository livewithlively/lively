#!/usr/bin/env node
// 위탁 본체의 묶음(#6830) — dist/agent-jobs/work-runner-main.js 를 dist/work-runner.js 하나로 묶는다. 게이트웨이가 부트 응답의 code 로 이 글을 보내고,
//  판이 `new Function("job", "require", code)` 로 돌린다. 전제: tsc 가 먼저 돌았다.
//  그 자리에는 node 말고 아무것도 없다고 본다 — 실리는 모듈을 못 박는다(DB · 설정 · 로그 · node_modules 가 딸려 오면 실패).
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { statSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = join(root, "dist", "work-runner.js");
const r = await build({
  absWorkingDir: root, entryPoints: ["dist/agent-jobs/work-runner-main.js"], outfile,
  bundle: true, platform: "node", format: "iife", target: "node20", minify: true, logLevel: "warning", metafile: true,
});
const strays = Object.keys(r.metafile.inputs).filter((p) => !/^dist\/(?:agent-jobs\/(?:work-runner(?:-main)?|pane-terms)|node\/(?:headless|model-line|run-metrics)|scheduler\/actions\/quota-hold)\.js$/.test(p));
if (strays.length) {
  console.error(`✗ 위탁 본체의 묶음에 있으면 안 되는 모듈이 딸려 왔다:\n  ${strays.join("\n  ")}`);
  process.exit(1);
}
console.log(`✓ 위탁 본체: dist/work-runner.js (${(statSync(outfile).size / 1024).toFixed(0)} KiB)`);
