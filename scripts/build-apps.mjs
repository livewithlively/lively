#!/usr/bin/env node
// build:apps — 기본 앱의 서버 코드(apps/builtin/<앱>/{server,shared}/**/*.ts)를 dist/builtin-apps/<앱>/ 로 짓는다(#6759).
//  타입 검사는 tsc(apps/tsconfig.json)가, 산출물은 esbuild 가 맡는다. 앱은 src/ 의 타입을 가져다 쓰는데, tsc 로 지으면 그 src/ 파일까지 함께 지어진다.
//  묶지 않고 파일마다 옮긴다 — 시험(*.test.ts)이 종전 dist 시험처럼 파일 단위로 돌고, 오류 자리가 원본과 맞는다.
//  dist/builtin-apps 는 이 스크립트만 쓴다. 원본이 사라진 산출물은 지운다.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FROM = path.join(root, "apps", "builtin");
const TO = path.join(root, "dist", "builtin-apps");

const walk = (dir) => readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

const check = spawnSync(process.execPath, [path.join(root, "node_modules", "typescript-native", "bin", "tsc"), "-p", "apps/tsconfig.json"], { cwd: root, stdio: "inherit" });
if (check.status !== 0) { console.error("[build:apps] 타입 검사 실패 — 짓지 않았다."); process.exit(check.status ?? 1); }

const all = readdirSync(FROM).flatMap((id) => ["server", "shared"].map((d) => path.join(FROM, id, d)).filter(existsSync).flatMap(walk));
const odd = all.filter((f) => !/\.ts$|\.pg-test\.mjs$/.test(f));   // 옮겨지지 않는 파일은 뜰 때가 아니라 여기서 알린다
if (odd.length) { console.error(`[build:apps] server/ · shared/ 에는 .ts 만 둔다: ${odd.map((f) => path.relative(root, f)).join(", ")}`); process.exit(1); }
const sources = all.filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"));
if (sources.length) await build({ entryPoints: sources, outdir: TO, outbase: FROM, bundle: false, format: "esm", platform: "node", target: "node22", sourcemap: true, logLevel: "warning" });

const wanted = new Set(sources.flatMap((f) => { const js = path.join(TO, path.relative(FROM, f)).replace(/\.ts$/, ".js"); return [js, js + ".map"]; }));
const stale = existsSync(TO) ? walk(TO).filter((f) => !wanted.has(f)) : [];
for (const f of stale) rmSync(f);
console.log(`[build:apps] 앱 서버 파일 ${sources.length}개${stale.length ? ` · 원본이 사라진 산출물 ${stale.length}개 삭제` : ""}`);
