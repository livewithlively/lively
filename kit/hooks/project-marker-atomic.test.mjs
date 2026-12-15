#!/usr/bin/env node
// 프로젝트 표식(.lively/project.json) 쓰기는 원자적이다 — 같은 순간 읽는 쪽이 빈 파일 · 반쪽 JSON 을 보지 않는다.
//  실행: node kit/hooks/project-marker-atomic.test.mjs (exit 0=통과)
//
//  왜: 받기 · 올리기 시드 훅(project-pull · project-pull-turn · project-push)이 표식을 그 자리에서 비우고 다시 쓰면(writeFileSync),
//   그 사이에 표식을 읽는 쪽이 빈 파일을 본다 — 기록 범위(record-scope findProjectMarker)는 «표식 없음» 으로 그 세션을 범위 밖으로 보고,
//   다른 판은 빈 것을 prev 로 읽고 그 위에 써서 project_id · last_pull 을 잃는다. CI 실측(2026-12-08 run 48130872256 —
//   project-sync-ledger #4959 E1): 뒤에서 받는 판이 표식을 고쳐 쓰는 순간 그것을 읽은 시험이 «Unexpected end of JSON input».
//   종전 판을 이 시험에 걸면 읽기의 약 16% 가 빈 파일이었다(맥미니, 3초 · 읽기 약 10만 번).
//
//  어떻게: 훅은 실행하면 곧바로 stdin 을 읽고 서버를 부르는 단독 스크립트라 불러올 수 없다 — 파일에서 readMarker · writeMarker 를
//   떼어 내 **실제로 돌린다**(떼어 낸 것이 훅 본문과 같은 글자다). 이 프로세스가 표식을 계속 고쳐 쓰는 동안 자식 프로세스가 계속 읽는다.
//
//  ⓘ 윈도우는 건너뛴다 — 윈도우의 rename 은 대상을 남이 그 순간 열고 있으면 실패하고, 훅은 그때 종전처럼 바로 덮어쓴다(표식은 캐시라
//   안 쓰는 것보다 낫다). 쉬지 않고 읽는 이 시험의 자식이 바로 그 «남» 이라 윈도우에선 이 시험이 재는 것이 성립하지 않는다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

if (process.platform === "win32") { console.log("skip  윈도우 — rename 이 열린 대상에서 실패하면 훅이 바로 덮어쓴다(머리말)"); process.exit(0); }

const HERE = path.dirname(fileURLToPath(import.meta.url));
//  MARKER_HOOK_DIR — 고치기 전 훅(git show)으로 같은 시험을 돌려 빨간불을 보는 자리(fail-first). 평소엔 비워 둔다.
const DIR = process.env.MARKER_HOOK_DIR || path.join(HERE, "examples");
const HOOKS = ["project-pull", "project-pull-turn", "project-push"];
const RUN_MS = 600;
const DEADLINE_MS = 12_000;
const MIN_READS = 1000;
const MIN_WRITES = 100;

let pass = 0, fail = 0;
const check = (n, cond, why = "") => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n}${why ? " — " + why : ""}`); } };

/** 훅 파일에서 readMarker · writeMarker 두 함수를 떼어 내 그 글자 그대로 만든다(fs · path 만 쓴다). */
function markerFns(file) {
  const src = fs.readFileSync(file, "utf8");
  const a = src.indexOf("function readMarker(");
  const w = src.indexOf("function writeMarker(");
  const b = w < 0 ? -1 : src.indexOf("\n}\n", w);
  if (a < 0 || w < a || b < 0) return null;
  return new Function("fs", "path", `${src.slice(a, b + 2)}\nreturn { readMarker, writeMarker };`)(fs, path);
}

//  읽는 쪽 — 쓰기가 끝날 때까지 쉬지 않고 읽어 «JSON 으로 안 읽히거나 project_id 가 없는» 판을 센다.
const READER = `
const fs = require("node:fs");
const [f, ready, observed, done, timeout, minReads] = process.argv.slice(1);
const until = Date.now() + Number(timeout);
let reads = 0, torn = 0, missing = 0;
fs.writeFileSync(ready, "");
while (Date.now() < until) {
  if (reads % 64 === 0 && fs.existsSync(done)) break;
  let s; try { s = fs.readFileSync(f, "utf8"); } catch { missing++; continue; }
  reads++;
  if (reads === Number(minReads)) fs.writeFileSync(observed, "");
  try { const j = JSON.parse(s); if (!j || j.project_id !== 7) torn++; } catch { torn++; }
}
process.stdout.write(JSON.stringify({ reads, torn, missing }));
`;

for (const id of HOOKS) {
  const fns = markerFns(path.join(DIR, `${id}.org-hook.mjs`));
  check(`${id} 배선 — readMarker · writeMarker 를 훅 파일에서 떼어 냈다`, !!fns);
  if (!fns) continue;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "marker-atomic-"));
  try {
    const live = path.join(root, ".lively");
    fs.mkdirSync(live);
    const file = path.join(live, "project.json");
    fs.writeFileSync(file, JSON.stringify({ project_id: 7, sync: "both", last_pull: 0 }) + "\n");
    const ready = path.join(root, "reader-ready");
    const observed = path.join(root, "reader-observed");
    const done = path.join(root, "writer-done");
    const child = spawn(process.execPath, ["-e", READER, file, ready, observed, done, String(DEADLINE_MS * 2), String(MIN_READS)], { env: { ...process.env, ...offlineLivelyEnv() }, stdio: ["ignore", "pipe", "inherit"] });
    let out = ""; child.stdout.setEncoding("utf8"); child.stdout.on("data", (c) => { out += c; });
    const closed = new Promise((r) => child.on("close", r));
    let writes = 0;
    try {
      const readyBy = Date.now() + DEADLINE_MS;
      while (!fs.existsSync(ready) && Date.now() < readyBy) await new Promise((r) => setTimeout(r, 10));
      if (fs.existsSync(ready)) {
        const start = Date.now();
        // 읽기가 시작된 뒤부터 센다. 파일시스템이 느려도 두 쪽이 최소 횟수만큼 겹친다.
        while (Date.now() < readyBy &&
               (Date.now() - start < RUN_MS || writes < MIN_WRITES || !fs.existsSync(observed))) {
          fns.writeMarker(root, { last_pull: ++writes });
        }
      }
    } finally {
      fs.writeFileSync(done, "");
      await closed;
    }
    let r = null; try { r = JSON.parse(out); } catch { r = null; }
    check(`${id} 배선 — 쓰는 동안 읽는 쪽이 충분히 읽었다(읽기 1천 번 이상 · 쓰기 1백 번 이상)`, !!r && r.reads >= MIN_READS && writes >= MIN_WRITES, JSON.stringify({ r, writes }));
    check(`${id} 표식을 고쳐 쓰는 동안 읽는 쪽은 빈 파일 · 반쪽 JSON · project_id 없는 판을 한 번도 안 본다`, !!r && r.torn === 0 && r.missing === 0, JSON.stringify({ r, writes }));
    const final = fns.readMarker(root);
    check(`${id} 고쳐 쓴 값이 남는다(마지막 last_pull · 앞의 칸 보존)`, final?.last_pull === writes && final?.project_id === 7 && final?.sync === "both", JSON.stringify(final));
    const left = fs.readdirSync(live).filter((n) => n !== "project.json");
    check(`${id} 임시 파일을 남기지 않는다`, left.length === 0, JSON.stringify(left));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

console.log(`\nproject-marker-atomic: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
