#!/usr/bin/env node
// lively resume (#905 C1 슬⑤c) — 다른 환경에서 내 세션 이어받기. 가짜 게이트웨이 + 진짜 CLI 서브프로세스 e2e.
//  실행: node kit/cli/session-resume.test.mjs   (npm test 체인)
//  계약:
//   🔴 소유자가 아니면(워터마크 403) 이어받지 못한다 — 파일도 안 내려온다.
//   🔴 중앙 기록이 없으면(bytes 0) 이어받을 내용이 없다고 알리고 멈춘다.
//   ✅ 소유자면 트랜스크립트를 이 머신의 claude 프로젝트 경로로 물질화하고 `claude --resume <sid>` 를 준비한다.
//   --print 는 물질화만 하고 명령만 출력(실제 claude 실행 없이 검증).
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";
import { pathWith, writeNoopBin } from "../testlib/os-sandbox.mjs";   // 스텁은 윈도우에서도 실행 가능해야 한다(#1510)

const CLI = path.join(fileURLToPath(import.meta.url), "..", "lively.mjs");
let pass = 0; const ok = (n) => { pass++; console.error(`ok  ${n}`); };

// ── 가짜 게이트웨이 — 세션별 소유/바이트/트랜스크립트. ──
const TRANSCRIPT = '{"type":"user","message":{"content":"안녕"}}\n{"type":"assistant","message":{"content":"네"}}\n';
const CODEX_SID = "00000000-0000-0000-0000-000000000601";
const DAMAGED_CODEX_SID = "00000000-0000-0000-0000-000000000609";
const STAMP = "2026-12-15T04:10:20.100Z";
const CODEX_TRANSCRIPT = JSON.stringify({
  type: "session_meta", timestamp: STAMP,
  payload: { id: CODEX_SID, timestamp: STAMP, cwd: os.tmpdir(), source: "cli", thread_source: "user" },
}) + "\n";
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const m = u.pathname.match(/^\/api\/ui\/v6\/sessions\/([^/]+)\/log(\/watermark)?$/);
  if (!m) { res.writeHead(404); return res.end(); }
  const sid = decodeURIComponent(m[1]);
  const body = sid === CODEX_SID ? CODEX_TRANSCRIPT : sid === DAMAGED_CODEX_SID ? "damaged\n" : TRANSCRIPT;
  // 소유권 모사: 'notmine' 은 워터마크 403(비소유자), 'empty' 는 bytes 0, 그 외는 소유자+내용 있음.
  if (m[2] === "/watermark") {
    if (sid === "notmine") { res.writeHead(403, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "이 세션 로그의 소유자가 아닙니다" })); }
    const away = sid === "elsewhere" && u.searchParams.get("find") === "1";   // #6706 — 다른 컴퓨터의 이름으로 있는 대화
    const bytes = sid === "empty" || (sid === "elsewhere" && !away) ? 0 : Buffer.byteLength(body);
    if (away) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ node: "pc-1", bytes, capture: { enabled: true } })); }
    res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ bytes, capture: { enabled: true } }));
  }
  if (sid === "elsewhere" && u.searchParams.get("node") !== "pc-1") { res.writeHead(404); return res.end(); }
  // 로그 원문(x-ndjson).
  res.writeHead(200, { "content-type": "application/x-ndjson", ...(sid === DAMAGED_CODEX_SID ? { "x-harness": "codex" } : {}) }); res.end(body);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const root = await fsp.mkdtemp(path.join(os.tmpdir(), "lively-resume-"));
// ⚠ 하네스(claude·codex)를 PATH 에서 가린다 — CLI 하위명령이 하네스를 만지는 순간 유닛 테스트가 **사람의 로컬
//  설치·MCP 설정에 시간과 결과를 의존**한다(#1431 실측: project-status 가 실제 `claude mcp list` 를 불러 36.5초).
//  `resume` 는 실제로 `claude` 를 띄우는 명령이라 여기선 특히 중요하다(--print 로 안 뜨더라도 관례로 막는다).
//  가드: kit/cli/cli-spawn-harness-sandbox.test.mjs
const STUB_BIN = path.join(root, "stub-bin");
fs.mkdirSync(STUB_BIN, { recursive: true });
for (const b of ["claude", "codex"]) writeNoopBin(STUB_BIN, b);
// CLI 를 격리 HOME + 격리 cwd 로 실행. --print 라 claude 는 안 뜬다.
//  ⚠ **async spawn 필수** — 가짜 게이트웨이가 이 프로세스에 있어, spawnSync 로 블로킹하면 이벤트루프가 멈춰
//    자식의 요청을 서버가 못 받아 교착한다(child↔server 상호대기).
function runResume(sid, home = fs.mkdtempSync(path.join(root, "home-"))) {
  const cwd = fs.mkdtempSync(path.join(root, "work-"));
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [CLI, "resume", sid, "--print", "--node", ""], {
      cwd, env: { ...process.env, ...offlineLivelyEnv(), PATH: pathWith(STUB_BIN), LIVELY_HOME: home,
        CODEX_HOME: path.join(home, "codex-private"), LIVELY_GATEWAY_URL: BASE, LIVELY_TOKEN: "t" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("close", (status) => resolve({ status, out }));
  });
}

try {
  // ── 🔴 비소유자 → 이어받기 거부, 파일 없음 ──
  {
    const r = await runResume("notmine");
    assert.notEqual(r.status, 0, "비소유자는 실패 종료");
    assert.match(r.out, /소유자가 아니거나|이어받을 수 없습니다/, "권한 없음 안내");
    assert.doesNotMatch(r.out, /물질화/, "🔴 비소유자에겐 트랜스크립트를 안 내려준다");
    ok("🔴 비소유자 → 이어받기 거부(파일 안 내려옴)");
  }

  // ── 🔴 중앙 기록 없음(bytes 0) → 이어받을 내용 없음 ──
  {
    const r = await runResume("empty");
    assert.notEqual(r.status, 0, "빈 세션은 실패 종료");
    assert.match(r.out, /이어받을 내용이 없습니다|중앙 기록이 없습니다/, "빈 기록 안내");
    ok("🔴 중앙 기록 0 → 이어받을 내용 없음");
  }

  // ── ✅ #6706 컴퓨터를 말하지 않아도 그 대화가 있는 자리에서 받는다 ──
  {
    const r = await runResume("elsewhere");
    assert.equal(r.status, 0, r.out); assert.match(r.out, /claude --resume elsewhere/);
    assert.equal(fs.readFileSync(r.out.match(/물질화:\s*(\S+\.jsonl)/)[1], "utf8"), TRANSCRIPT);
    ok("✅ 컴퓨터를 말하지 않아도 서버가 알려 준 자리에서 받는다");
  }

  // ── ✅ 소유자 → 물질화 + claude --resume 준비 ──
  {
    const r = await runResume("s-mine");
    assert.equal(r.status, 0, "소유자는 정상 종료");
    assert.match(r.out, /claude --resume s-mine/, "claude --resume 명령을 준비");
    // 물질화 경로를 stdout 에서 추출해 실제 파일·내용 검증.
    const mm = r.out.match(/물질화:\s*(\S+\.jsonl)/);
    assert.ok(mm, "물질화 경로를 출력");
    const file = mm[1];
    assert.ok(file.endsWith(path.join("s-mine.jsonl")), "파일명이 <sid>.jsonl");
    assert.match(file.replace(/\\/g, "/"), /\.claude\/projects\//, "claude 프로젝트 경로로 물질화");   // 구분자 무관(#1510)
    assert.equal(fs.readFileSync(file, "utf8"), TRANSCRIPT, "✅ 중앙 트랜스크립트를 그대로 로컬에 물질화");
    ok("✅ 소유자 → 트랜스크립트 물질화 + claude --resume 준비");
  }

  {
    const home = fs.mkdtempSync(path.join(root, "home-"));
    const r = await runResume(CODEX_SID, home);
    assert.equal(r.status, 0, r.out);
    assert.ok(r.out.includes(`codex resume ${CODEX_SID}`), r.out);
    const rollout = path.join(home, "codex-private", "sessions", "2026", "12", "15", `rollout-2026-12-15T04-10-20-${CODEX_SID}.jsonl`);
    assert.equal(fs.readFileSync(rollout, "utf8"), CODEX_TRANSCRIPT);

    fs.appendFileSync(rollout, '{"type":"event_msg","payload":{"type":"task_complete"}}\n');
    const longer = fs.readFileSync(rollout, "utf8");
    assert.equal((await runResume(CODEX_SID, home)).status, 0);
    assert.equal(fs.readFileSync(rollout, "utf8"), longer, "진행 중 로컬 기록 보존");

    const other = CODEX_TRANSCRIPT.replace(STAMP, "2026-12-14T04:10:20.100Z");
    fs.writeFileSync(rollout, other);
    assert.equal((await runResume(CODEX_SID, home)).status, 1);
    assert.equal(fs.readFileSync(rollout, "utf8"), other, "서로 다른 기록을 덮어쓰지 않는다");
    ok("코덱스 복원은 CODEX_HOME과 날짜 경로를 쓰고 기존 기록을 보존");
  }
  {
    const home = fs.mkdtempSync(path.join(root, "home-"));
    const r = await runResume(DAMAGED_CODEX_SID, home);
    assert.equal(r.status, 1);
    assert.match(r.out, /코덱스 기록의 세션 정보/);
    assert.deepEqual(fs.readdirSync(home), []);
    ok("코덱스 중앙 기록이 손상되면 다른 하네스 경로에 쓰지 않는다");
  }

  // ── 잘못된 세션 id → 사용법(2) ──
  {
    const r = await runResume("bad id!");
    assert.equal(r.status, 2, "형식 오류는 exit 2");
    assert.match(r.out, /사용법/, "사용법 안내");
    ok("잘못된 세션 id → 사용법(exit 2)");
  }

  console.log(`\n${pass} passed`);
} finally {
  server.close();
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
}
