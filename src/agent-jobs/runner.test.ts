// 작업 컨테이너 판(부트 + 본체) — **진짜 노드 프로세스**로 돌려 부작용을 본다 (#4490).
//  가짜 게이트웨이(HTTP)가 boot·tick·result 를 받고, 가짜 하네스(노드 스크립트)가 stream-json 을 낸다. 판이 실제로 무엇을 불렀고
//  무엇을 하네스에 넘겼는지(stdin·argv·env·MCP 파일)를 그쪽 기록으로 단언한다. 행 번호(R1~R6)는 지식 agent-job-container-research-4490 엣지 표.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { BOOT_SOURCE, RUNNER_SOURCE, MCP_CONFIG_PLACEHOLDER, CONFIG_DIR_PLACEHOLDER, SYSTEM_PROMPT_PLACEHOLDER, WORK_DIR_PLACEHOLDER, JOB_BOOT_ENV, JOB_ID_ENV, JOB_PORT_ENV, JOB_WS_ENV, TMUX_ARG_MAX, RUNNER_GATEWAY, EFFORT_LEVELS, claudeJobArgv, PLUGIN_DIR_PLACEHOLDER, JOB_DIR_PLACEHOLDER, JOB_DIR_ENV } from "./runner.js";
import { parseSteps } from "./plan.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
  try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-job-test-"));
const FAKE = path.join(tmp, "fake-harness.cjs");
//  가짜 하네스 — 받은 것(argv · env 일부 · stdin · MCP 파일 내용)을 기록 파일에 남기고, 모드대로 stream-json 을 낸다.
fs.writeFileSync(FAKE, `
const fs = require("fs");
const rec = process.env.FAKE_RECORD;
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { stdin += d; });
process.stdin.on("end", () => {
  const i = process.argv.indexOf("--mcp-config");
  const mcpFile = i > 0 ? process.argv[i + 1] : null;
  //  #5101 — 설정 폴더(CLAUDE_CONFIG_DIR)에 판이 되돌려 놓은 앞 대화가 있나 보고(projects/ 아래 어느 폴더든 · 그 안의 «저장한 파일» 안내가 가리키는
  //   파일이 실제로 있나), 진짜 claude 처럼 제 대화 파일 · 큰 도구 결과 파일을 남긴다(projects/<폴더>/<대화 id>.jsonl · <대화 id>/tool-results/*.txt).
  const path = require("path");
  const cfg = process.env.CLAUDE_CONFIG_DIR || null;
  let restored = null, restoredRef = null, strays = null;
  const sk = cfg ? path.join(cfg, "skills") : null;
  const skills = sk && fs.existsSync(sk) ? Object.fromEntries(fs.readdirSync(sk).map((n) => [n, fs.readFileSync(path.join(sk, n, "SKILL.md"), "utf8")])) : null;
  if (process.env.FAKE_TRANSCRIPT && cfg) {
    const pj = path.join(cfg, "projects");
    const conv = process.env.FAKE_RESUME_CONV || "none";
    for (const sub of fs.existsSync(pj) ? fs.readdirSync(pj) : []) {
      const rf = path.join(pj, sub, conv + ".jsonl");
      if (fs.existsSync(rf)) restored = fs.readFileSync(rf, "utf8");
    }
    const m = restored && /saved to (\\/[^ \\n]+)/.exec(restored);
    restoredRef = m ? (fs.existsSync(m[1]) ? fs.readFileSync(m[1], "utf8") : "없음:" + m[1]) : null;
    strays = fs.readdirSync(path.dirname(cfg)).filter((n) => n !== "cfg" && n !== "prompt.txt" && n !== "mcp.json" && n !== "system.md");
    const d = path.join(pj, "-fake-cwd");
    const sid = "0a1b2c3d-0000-4000-8000-000000000001";
    fs.mkdirSync(path.join(d, sid, "tool-results"), { recursive: true });
    if (process.env.FAKE_BIG) fs.writeFileSync(path.join(d, sid + ".jsonl"), require("crypto").randomBytes(65536));
    else {
      fs.writeFileSync(path.join(d, sid, "tool-results", "big.txt"), "큰 결과");
      fs.writeFileSync(path.join(d, sid + ".jsonl"), "line1 Output has been saved to " + path.join(d, sid, "tool-results", "big.txt") + " end\\n");
      //  묶음에 실리면 안 되는 것 — 설정 폴더 밖을 가리키는 링크(파일 · 폴더 — 따라가면 판의 임시 폴더를 돌며 지시 원문까지 싣는다) · 꼴 밖 이름(공백 · 한글).
      fs.symlinkSync(path.join(path.dirname(cfg), "prompt.txt"), path.join(d, "link.jsonl"));
      fs.symlinkSync(path.dirname(cfg), path.join(d, "linkdir"));
      fs.writeFileSync(path.join(d, "공백 이름.txt"), "꼴 밖");
      if (process.env.FAKE_MANY) { fs.mkdirSync(path.join(d, "many")); for (let i = 0; i < 2001; i++) fs.writeFileSync(path.join(d, "many", "f" + i + ".txt"), "x"); }
    }
  }
  const si = process.argv.indexOf("--append-system-prompt-file");
  const sysFile = si > 0 ? process.argv[si + 1] : null;
  fs.writeFileSync(rec, JSON.stringify({
    cfg, restored, restoredRef, strays, skills,
    argv: process.argv.slice(2), stdin, cwd: process.cwd(),
    env: { boot: process.env.${JOB_BOOT_ENV} ?? null, id: process.env.${JOB_ID_ENV} ?? null, extra: process.env.EXTRA ?? null,
      port: process.env.${JOB_PORT_ENV} ?? null, ws: process.env.${JOB_WS_ENV} ?? null },
    mcp: mcpFile && fs.existsSync(mcpFile) ? fs.readFileSync(mcpFile, "utf8") : null,
    mcpMode: mcpFile && fs.existsSync(mcpFile) ? (fs.statSync(mcpFile).mode & 0o777) : null,
    sys: sysFile && fs.existsSync(sysFile) ? fs.readFileSync(sysFile, "utf8") : null,
    sysMode: sysFile && fs.existsSync(sysFile) ? (fs.statSync(sysFile).mode & 0o777) : null,
    sysFile,
  }));
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  out({ type: "system", subtype: "init", session_id: "0a1b2c3d-0000-4000-8000-000000000001", model: "fake-model" });
  out({ type: "assistant", message: { content: [{ type: "text", text: "일하는 중" }, { type: "tool_use", name: "Bash" }] } });
  process.stderr.write("fake stderr line\\n");
  if (process.env.FAKE_MODE === "hang") { setInterval(() => {}, 1000); return; }
  if (process.env.FAKE_MODE === "tools") {
    //  도구 호출 단계 — 두 호출을 내고 150ms 뒤 결과(하나는 오류 · 모르는 id 하나)를 돌려준 다음, 끝나지 않는 호출 하나를 더 낸다.
    out({ type: "assistant", message: { content: [
      { type: "tool_use", id: "toolu_1", name: "mcp__lively__knowledge_search", input: { q: "검색어", limit: 20 } },
      { type: "tool_use", id: "toolu_2", name: "mcp__lively__knowledge_get", input: { name: "x".repeat(400) } }] } });
    setTimeout(() => {
      out({ type: "user", message: { role: "user", content: [
        { type: "tool_result", tool_use_id: "toolu_1", content: "도구 결과 글은 싣지 않는다" },
        { type: "tool_result", tool_use_id: "toolu_2", is_error: true, content: "없는 문서" },
        { type: "tool_result", tool_use_id: "toolu_unknown", content: "모르는 호출" }] } });
      out({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_3", name: "Read", input: "plain" }] } });
    }, 150);
  }
  setTimeout(() => {
    out({ type: "result", subtype: "success", is_error: false, result: "끝난 답", num_turns: 2, duration_ms: 42, total_cost_usd: 0.01, usage: { input_tokens: 3 }, session_id: "0a1b2c3d-0000-4000-8000-000000000001" });
    process.exit(1);   // 답을 내고 1 로 끝나는 하네스도 있다 — 판은 종료코드를 그대로 보고한다
  }, 700);
});
`);

interface Seen {
  boot: number; ticks: Array<Record<string, unknown>>; results: Array<Record<string, unknown>>; auth: string[]; tickAt: number[]; resultAt: number[];
  /** 요청마다 실린 워크스페이스 머리(#5082 — 박스 위 판만 싣는다) · 그 요청의 경로. */
  ws: Array<{ url: string; ws: string | string[] | undefined }>;
  /** 시작 실패 보고(#4829 boot-failed) — 비밀 · 본문. */
  failed: Array<{ auth: string | undefined; body: Record<string, unknown> }>;
  /** #5101 대화 기록 보고 — 받은 시각 · 비밀 · 내용 형식 · 대화 id 머리 · 본문(바이트). */
  transcripts: Array<{ at: number; auth: string | undefined; type: string | undefined; conv: string | string[] | undefined; body: Buffer }>;
}

/** 가짜 게이트웨이 — 시나리오별 응답. */
async function gateway(o: {
  mode: "ok" | "hang" | "tools"; timeoutMs: number; cancelAfterTicks?: number; resultFailFirst?: boolean; resultDelayMs?: number; record: string;
  /** 부트 200 의 본문을 이 글로(JSON 아님) · 판 본체 코드를 이것으로(곧바로 던지는 본체) · 시작 실패 보고에 답하지 않기 · 머리만 주고 멈추기. */
  bootRaw?: string; runnerCode?: string; failedHang?: boolean; failedStall?: boolean;
  /** #5101 부트 응답에 더할 칸(transcriptMax · transcript …) · 하네스 env 에 더할 것(CLAUDE_CONFIG_DIR 자리표 · 가짜 하네스 모드). */
  bootExtra?: Record<string, unknown>; envExtra?: Record<string, string>;
  /** #5082 앱 판 지시 — 주면 부트 응답에 system 과 지시 파일 자리표 인자를 싣는다. */
  system?: string;
  /** #5101 대화 기록 보고에 이 상태로 답한다(4xx — 판은 다시 보내지 않는다) · 또는 받지 않음(200 stored:false). */
  transcriptStatus?: number; transcriptNotStored?: boolean;
}): Promise<{ port: number; seen: Seen; close: () => Promise<void> }> {
  const seen: Seen = { boot: 0, ticks: [], results: [], auth: [], tickAt: [], resultAt: [], failed: [], ws: [], transcripts: [] };
  let resultCalls = 0;
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => { chunks.push(d); });
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const body = raw.toString("utf8");
      seen.auth.push(`${req.url} ${req.headers.authorization}`);
      seen.ws.push({ url: String(req.url), ws: req.headers["x-lively-workspace"] });
      const json = (status: number, v: unknown): void => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.url === "/api/agent-jobs/1/boot") {
        seen.boot++;
        if (req.headers.authorization !== "Bearer BOOT-SECRET") return json(401, { error: "no" });
        if (o.bootRaw !== undefined) { res.writeHead(200, { "content-type": "text/html" }); res.end(o.bootRaw); return; }
        return json(200, {
          id: 1, secret: "CALLBACK-SECRET", code: o.runnerCode ?? RUNNER_SOURCE.replace(/port: 8080/, `port: ${port}`),
          argv: [process.execPath, FAKE, "--mcp-config", MCP_CONFIG_PLACEHOLDER, ...(o.system !== undefined ? ["--append-system-prompt-file", SYSTEM_PROMPT_PLACEHOLDER] : []), "--flag"],
          ...(o.system !== undefined ? { system: o.system } : {}),
          prompt: "프롬프트 — 한글과 \"따옴표\"\n둘째 줄", mcp: { mcpServers: { lively: { type: "http", url: "x" } } },
          env: { EXTRA: "1", FAKE_MODE: o.mode, FAKE_RECORD: o.record, ...(o.envExtra ?? {}) }, cwd: tmp,
          timeoutMs: o.timeoutMs, tickMs: 150, tailMax: 4000, resultMax: 1000, stderrMax: 500, ...(o.bootExtra ?? {}),
        });
      }
      if (req.url === "/api/agent-jobs/1/boot-failed") {
        seen.failed.push({ auth: req.headers.authorization, body: JSON.parse(body || "{}") });
        if (o.failedHang) return;   // 답하지 않는다 — 판은 5초 뒤 스스로 끝나야 한다
        if (o.failedStall) { res.writeHead(200, { "content-type": "application/json" }); res.write("{"); return; }   // 머리만 주고 본문이 멈춘다
        return json(200, { ok: true });
      }
      if (req.url === "/api/agent-jobs/1/tick") {
        seen.ticks.push(JSON.parse(body || "{}"));
        seen.tickAt.push(Date.now());
        //  가짜 하네스가 뜬 것(기록 파일)을 보고 중단한다 — 바쁜 컴퓨터에서는 뜨기도 전에 끊겨, 재려던 것(뜬 뒤의 중단)을 재지 못한다.
        return json(200, { cancel: o.cancelAfterTicks !== undefined && seen.ticks.length >= o.cancelAfterTicks && fs.existsSync(o.record) });
      }
      if (req.url === "/api/agent-jobs/1/transcript") {
        seen.transcripts.push({ at: Date.now(), auth: req.headers.authorization, type: req.headers["content-type"], conv: req.headers["x-lvly-conversation"], body: raw });
        if (o.transcriptStatus) return json(o.transcriptStatus, { error: "거절" });
        return json(200, { ok: true, stored: !o.transcriptNotStored });
      }
      if (req.url === "/api/agent-jobs/1/result") {
        resultCalls++;
        seen.results.push(JSON.parse(body || "{}"));
        seen.resultAt.push(Date.now());
        if (o.resultFailFirst && resultCalls === 1) return json(503, { error: "busy" });
        if (o.resultDelayMs) { setTimeout(() => json(200, { ok: true }), o.resultDelayMs); return; }
        return json(200, { ok: true });
      }
      json(404, {});
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as { port: number }).port;
  return { port, seen, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

/** 진짜 부트를 진짜 노드로 — 포트만 가짜 게이트웨이로 바꾼다(한 군데 — 배선 단언). */
function runBoot(port: number, env: Record<string, string> = {}): Promise<number | null> {
  const src = BOOT_SOURCE.replace(/port:8080/, `port:${port}`);
  assert.notEqual(src, BOOT_SOURCE, "부트의 포트 자리를 못 찾았다(시험 배선)");
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["-e", src], { cwd: tmp, env: { ...process.env, ...env, [JOB_ID_ENV]: "1", [JOB_BOOT_ENV]: "BOOT-SECRET" }, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; });
    const kill = setTimeout(() => { p.kill("SIGKILL"); }, 30_000);
    p.on("close", (code) => { clearTimeout(kill); if (code !== 0) console.log(`  (부트 stderr: ${err.slice(0, 300)})`); resolve(code); });
  });
}

await t("R1 부트는 tmux 인자 상한 안 · 부트와 본체 둘 다 문법이 맞다 · 게이트웨이 주소는 루프백 8080", () => {
  assert.ok(BOOT_SOURCE.length <= TMUX_ARG_MAX, `부트 ${BOOT_SOURCE.length}자`);
  assert.doesNotThrow(() => new Function(BOOT_SOURCE));
  assert.doesNotThrow(() => new Function("job", "require", RUNNER_SOURCE));
  assert.deepEqual(RUNNER_GATEWAY, { host: "127.0.0.1", port: 8080 });
  assert.equal((RUNNER_SOURCE.match(/port: 8080/g) ?? []).length, 1);
  assert.equal((BOOT_SOURCE.match(/port:8080/g) ?? []).length, 1);
});

await t("R2 정상 — 박동 · 결과 한 번(답·대화 id·종료코드) · 프롬프트는 stdin · MCP 자리표는 0600 파일 · 부트 env 는 하네스에 안 간다", async () => {
  const record = path.join(tmp, "r2.json");
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(g.seen.boot, 1);
    assert.ok(g.seen.ticks.length >= 1, `박동 ${g.seen.ticks.length}`);
    assert.equal(g.seen.results.length, 1);
    const r = g.seen.results[0] as Record<string, any>;
    assert.equal(r.exit_code, 1);
    assert.equal(r.stopped, null);
    assert.equal(r.conversation_id, "0a1b2c3d-0000-4000-8000-000000000001");
    assert.equal(r.model, "fake-model");
    assert.equal(r.result.text, "끝난 답");
    assert.equal(r.result.is_error, false);
    assert.equal(r.result.cost_usd, 0.01);
    assert.match(r.tail, /일하는 중/);
    assert.match(r.tail, /▸ Bash/);
    assert.match(r.stderr_tail, /fake stderr line/);
    //  콜백은 부트 뒤 전부 콜백 비밀로 — 부트 비밀은 부트 한 번에만 실렸다.
    const after = g.seen.auth.filter((a) => !a.includes("/boot"));
    assert.ok(after.length >= 2 && after.every((a) => a.endsWith("Bearer CALLBACK-SECRET")), JSON.stringify(g.seen.auth));
    const h = JSON.parse(fs.readFileSync(record, "utf8"));
    assert.equal(h.stdin, "프롬프트 — 한글과 \"따옴표\"\n둘째 줄");
    assert.deepEqual(h.env, { boot: null, id: null, extra: "1", port: null, ws: null });
    assert.ok(g.seen.ws.length >= 3 && g.seen.ws.every((x) => x.ws === undefined), "#5082 F1 — 포트 · 워크스페이스 env 가 없으면 머리를 싣지 않는다(매니지드 종전 그대로)");
    assert.equal(h.cwd, fs.realpathSync(tmp));
    assert.equal(h.argv[0], "--mcp-config");
    assert.notEqual(h.argv[1], MCP_CONFIG_PLACEHOLDER);
    assert.equal(h.argv[2], "--flag");
    assert.deepEqual(JSON.parse(h.mcp), { mcpServers: { lively: { type: "http", url: "x" } } });
    assert.equal(h.mcpMode, 0o600);
    assert.ok(!fs.existsSync(h.argv[1]), "판이 끝나면 임시 폴더(프롬프트·MCP 파일)를 지운다");
  } finally { await g.close(); }
});

await t("ST1 도구 호출 단계 — tool_use 를 본 때 시작 · 같은 id 의 tool_result 를 본 때 끝 · 오류 · 입력 앞머리만(결과 글 없음) · id 없는 · 끝나지 않은 호출은 끝 없음 · 박동과 결과에 함께", async () => {
  const record = path.join(tmp, "st1.json");
  const g = await gateway({ mode: "tools", timeoutMs: 20_000, record });
  try {
    assert.equal(await runBoot(g.port), 0);
    const r = g.seen.results[0] as Record<string, any>;
    const steps = r.steps as Array<Record<string, any>>;
    assert.deepEqual(steps.map((s) => s.name), ["Bash", "mcp__lively__knowledge_search", "mcp__lively__knowledge_get", "Read"]);
    const [bash, search, get, read] = steps;
    assert.equal(bash.id, null);
    assert.equal(bash.ended_at, null, "id 없는 호출은 결과와 짝지을 수 없다");
    assert.equal(search.id, "toolu_1");
    assert.equal(search.input, JSON.stringify({ q: "검색어", limit: 20 }));
    assert.equal(search.is_error, false);
    const took = Date.parse(search.ended_at) - Date.parse(search.started_at);
    assert.ok(took >= 100 && took < 5_000, `호출 시간 ${took}ms`);
    assert.equal(get.is_error, true);
    assert.equal(get.input.length, 160, "입력은 앞머리만");
    assert.equal(read.input, "plain");
    assert.equal(read.ended_at, null, "끝나지 않은 호출");
    assert.ok(!JSON.stringify(steps).includes("도구 결과 글은 싣지 않는다"), "도구 결과 글은 싣지 않는다");
    assert.deepEqual(parseSteps(steps), steps, "판이 보낸 모양을 게이트웨이 해석이 그대로 받는다 — 키 이름이 어긋나면 단계가 말없이 버려진다");
    assert.ok(g.seen.ticks.length >= 1 && g.seen.ticks.every((k) => Array.isArray(k.steps)), "박동에도 단계가 실린다");
  } finally { await g.close(); }
});

await t("#5082 U1 앱 판 지시 — 판이 지시 글을 작업 폴더(0700) 안 0600 파일로 쓰고 자리표를 그 경로로 · 하네스가 같은 글을 읽는다 · 끝나면 폴더째 지운다", async () => {
  const record = path.join(tmp, "u1.json");
  const sys = "정책 표를 조회해 답하라 — 한글과 \"따옴표\"\n둘째 줄";
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record, system: sys });
  try {
    assert.equal(await runBoot(g.port), 0);
    const h = JSON.parse(fs.readFileSync(record, "utf8"));
    const at = h.argv.indexOf("--append-system-prompt-file");
    assert.ok(at >= 0 && h.argv[at + 1] !== SYSTEM_PROMPT_PLACEHOLDER, JSON.stringify(h.argv));
    assert.equal(h.sys, sys, "하네스가 읽은 지시 = 받은 지시");
    assert.equal(h.sysMode, 0o600);
    assert.equal(path.basename(path.dirname(h.sysFile)).startsWith("lvly-job-"), true, "판의 임시 작업 폴더 안");
    assert.ok(!fs.existsSync(h.sysFile), "끝나면 지운다");
    assert.equal(g.seen.results.length, 1);
  } finally { await g.close(); }
});

await t("#5082 U2 앱 판 지시가 없으면 — 지시 파일을 만들지 않고 인자도 그대로(종전 작업 무회귀)", async () => {
  const record = path.join(tmp, "u2.json");
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record });
  try {
    assert.equal(await runBoot(g.port), 0);
    const h = JSON.parse(fs.readFileSync(record, "utf8"));
    assert.ok(!h.argv.includes("--append-system-prompt-file"));
    assert.equal(h.sysFile, null);
  } finally { await g.close(); }
});

await t("R3 시간 상한 — 하네스를 끊고 stopped=timeout 으로 보고한다", async () => {
  const record = path.join(tmp, "r3.json");
  const g = await gateway({ mode: "hang", timeoutMs: 600, record });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(g.seen.results.length, 1);
    const r = g.seen.results[0] as Record<string, any>;
    assert.equal(r.stopped, "timeout");
    assert.equal(r.result, null);
    assert.equal(r.signal, "SIGTERM");
  } finally { await g.close(); }
});

await t("R4 박동 응답이 cancel 이면 — 하네스를 끊고 stopped=canceled", async () => {
  const record = path.join(tmp, "r4.json");
  const g = await gateway({ mode: "hang", timeoutMs: 20_000, cancelAfterTicks: 1, record });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(g.seen.results.length, 1);
    assert.equal((g.seen.results[0] as Record<string, unknown>).stopped, "canceled");
  } finally { await g.close(); }
});

await t("R5 결과 콜백이 5xx 면 다시 보낸다 — 두 번째를 받는다", async () => {
  const record = path.join(tmp, "r5.json");
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, resultFailFirst: true, record });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(g.seen.results.length, 2);
    assert.deepEqual(g.seen.results[0], g.seen.results[1]);
  } finally { await g.close(); }
});

await t("부트 비밀이 틀리면(401) 판은 하네스를 안 띄우고 실패를 알린 뒤(같은 비밀 · #4829) 0 아닌 코드로 끝난다", async () => {
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "x.json") });
  try {
    const src = BOOT_SOURCE.replace(/port:8080/, `port:${g.port}`);
    const code = await new Promise<number | null>((resolve) => {
      const p = spawn(process.execPath, ["-e", src], { env: { ...process.env, [JOB_ID_ENV]: "1", [JOB_BOOT_ENV]: "WRONG" }, stdio: "ignore" });
      p.on("close", resolve);
    });
    assert.equal(code, 3);
    assert.equal(g.seen.ticks.length + g.seen.results.length, 0);
    assert.ok(!fs.existsSync(path.join(tmp, "x.json")), "하네스가 떴다");
    assert.deepEqual(g.seen.failed, [{ auth: "Bearer WRONG", body: { stage: "boot", status: 401, message: '{"error":"no"}' } }], "한 번 · 부트에 쓴 비밀로");
  } finally { await g.close(); }
});

await t("F1 부트 응답이 JSON 이 아니면 — stage boot · 200 으로 알리고 4 로 끝난다(하네스 안 띄움)", async () => {
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "f1.json"), bootRaw: "<html>proxy</html>" });
  try {
    assert.equal(await runBoot(g.port), 4);
    assert.equal(g.seen.failed.length, 1);
    assert.deepEqual(g.seen.failed[0]!.body, { stage: "boot", status: 200, message: "응답이 JSON 이 아닙니다" });
    assert.equal(g.seen.failed[0]!.auth, "Bearer BOOT-SECRET");
    assert.equal(g.seen.ticks.length + g.seen.results.length, 0);
  } finally { await g.close(); }
});

await t("F2 판 본체가 곧바로 던지면 — stage runner 와 그 말로 알리고 5 로 끝난다", async () => {
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "f2.json"), runnerCode: `throw new Error("본체 깨짐 " + job.id)` });
  try {
    assert.equal(await runBoot(g.port), 5);
    assert.deepEqual(g.seen.failed.map((f) => f.body), [{ stage: "runner", status: 0, message: "본체 깨짐 1" }]);
    assert.ok(!fs.existsSync(path.join(tmp, "f2.json")), "하네스가 떴다");
  } finally { await g.close(); }
});

await t("F4 실패 보고의 답이 머리만 오고 멈춰도 5초 남짓에 같은 종료 코드로 끝난다(격리 리뷰 — 종전엔 0)", async () => {
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "f4.json"), bootRaw: "x", failedStall: true });
  try {
    const t0 = Date.now();
    assert.equal(await runBoot(g.port), 4);
    const took = Date.now() - t0;
    assert.equal(g.seen.failed.length, 1);
    assert.ok(took >= 4_500 && took < 9_000, `${took}ms`);
  } finally { await g.close(); }
});

await t("F3 실패 보고에 게이트웨이가 답하지 않아도 판은 5초 남짓에 끝난다(컨테이너가 남지 않게)", async () => {
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "f3.json"), bootRaw: "x", failedHang: true });
  try {
    const t0 = Date.now();
    assert.equal(await runBoot(g.port), 4);
    const took = Date.now() - t0;
    assert.equal(g.seen.failed.length, 1);
    assert.ok(took >= 4_500 && took < 9_000, `${took}ms`);
  } finally { await g.close(); }
});

await t("claudeJobArgv — 훅 끔 · 멤버 MCP 안 실음 · MCP 자리표 · 모델·이어받기 · 모델 이름이 플래그로 못 들어간다", () => {
  const a = claudeJobArgv({ model: "sonnet", resume: "0a1b2c3d-0000-4000-8000-000000000001", mcp: true });
  assert.deepEqual(a.slice(0, 6), ["claude", "-p", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"]);
  assert.equal(a[a.indexOf("--settings") + 1], JSON.stringify({ disableAllHooks: true }));
  assert.ok(a.includes("--strict-mcp-config"));
  assert.equal(a[a.indexOf("--mcp-config") + 1], MCP_CONFIG_PLACEHOLDER);
  assert.equal(a[a.indexOf("--model") + 1], "sonnet");
  assert.equal(a[a.indexOf("--resume") + 1], "0a1b2c3d-0000-4000-8000-000000000001");
  assert.equal(a[a.indexOf("--resume") + 2], "--fork-session", "#5101 이어받기는 늘 갈라서 — 앞 대화 파일은 그대로");
  assert.ok(!a.includes("--no-session-persistence"), "이어받기를 위해 대화를 남긴다");
  const b = claudeJobArgv({ mcp: false });
  assert.ok(b.includes("--strict-mcp-config") && !b.includes("--mcp-config") && !b.includes("--model") && !b.includes("--resume"));
  assert.ok(!b.includes("--fork-session"), "이어받지 않으면 가르지도 않는다");
  assert.ok(!a.includes("--tools") && !b.includes("--tools"), "단발이 아니면 도구를 끄지 않는다");
  //  #4488 단발(bare) — 내장 도구 전부 끔(`--tools ""`) · MCP 없음.
  const c = claudeJobArgv({ mcp: false, bare: true });
  assert.equal(c[c.indexOf("--tools") + 1], "", "빈 문자열 인자 하나로 도구를 끈다");
  assert.ok(!c.includes("--mcp-config"));
  for (const bad of ["--dangerously-x", "-p", "a b", "x;rm"]) assert.throws(() => claudeJobArgv({ model: bad, mcp: false }), bad);
  //  #5082 앱 판 지시 — 지시 파일 자리표 · 작업 폴더 설정 끔(user 만). 없으면 둘 다 없다(단발 · MCP 작업 모두).
  for (const o of [{ mcp: true }, { mcp: false, bare: true }]) {
    const s = claudeJobArgv({ ...o, system: true });
    assert.equal(s[s.indexOf("--append-system-prompt-file") + 1], SYSTEM_PROMPT_PLACEHOLDER, JSON.stringify(o));
    assert.equal(s[s.indexOf("--setting-sources") + 1], "user", JSON.stringify(o));
    const n = claudeJobArgv({ ...o, system: false });
    assert.ok(!n.includes("--append-system-prompt-file") && !n.includes("--setting-sources"), JSON.stringify(o));
  }
  assert.ok(!a.includes("--setting-sources"), "지시가 없으면 종전 그대로(작업 폴더 설정을 읽는다)");
  //  #6666 도구 찾기 — 내장 도구를 끈 작업에서만 뜻이 있다. 셸 · 파일 도구를 함께 열면 «라이블리 MCP 만» 이 깨진다.
  const tools = (o: Partial<Parameters<typeof claudeJobArgv>[0]>): string | null => { const x = claudeJobArgv({ mcp: true, ...o }), i = x.indexOf("--tools"); return i < 0 ? null : x[i + 1]; };
  assert.deepEqual([tools({ mcpOnly: true, search: true }), tools({ mcpOnly: true, skills: true, search: true }), tools({ mcpOnly: true, skills: true }), tools({ mcpOnly: true }), tools({ bare: true, search: true, skills: true }), tools({ search: true })],
    ["ToolSearch", "Skill,ToolSearch", "Skill", "", "", null]);
});

// ── 앱 AI 작업의 «라이블리 MCP 만»(매니페스트 ai.mcp_only) — 하네스 인자(사양 S17~S20 · S23) ──
//  이게 틀리면: «MCP 만» 작업이 셸 · 파일 · 웹 같은 내장 도구(작업 폴더 설정의 명령까지)를 연 채 돌거나, 라이블리 MCP 까지 잃거나, 선언하지 않은 작업이 도구를 잃는다.
/** 그 깃발들과 각각 바로 뒤 인자를 뺀 나머지 — «그것 말고는 종전 그대로» 를 대조한다. */
const without = (a: string[], ...flags: string[]): string[] =>
  flags.reduce((acc, f) => { const i = acc.indexOf(f); return i < 0 ? acc : [...acc.slice(0, i), ...acc.slice(i + 2)]; }, a);
const count = (a: string[], flag: string): number => a.filter((x) => x === flag).length;
const RESUME = "0a1b2c3d-0000-4000-8000-000000000001";

await t("mcp_only S17 claudeJobArgv — «MCP 만» 은 `--tools` 바로 뒤 빈 문자열로 내장 도구를 모두 끈다 · 라이블리 MCP 자리표 · 그 밖의 인자는 종전 그대로(S23 설정 출처 말고)", () => {
  const o = { model: "sonnet", resume: RESUME, mcp: true };
  const a = claudeJobArgv({ ...o, mcpOnly: true });
  const at = a.indexOf("--tools");
  assert.ok(at > 0, JSON.stringify(a));
  assert.equal(a[at + 1], "", "빈 문자열 인자 하나 — 도구 이름을 하나도 주지 않는다");
  assert.equal(count(a, "--tools"), 1);
  assert.equal(a[a.indexOf("--mcp-config") + 1], MCP_CONFIG_PLACEHOLDER, "라이블리 MCP 는 그대로 싣는다");
  for (const flag of ["-p", "--dangerously-skip-permissions", "--strict-mcp-config"]) assert.ok(a.includes(flag), flag);
  assert.equal(a[a.indexOf("--output-format") + 1], "stream-json");
  assert.equal(a[a.indexOf("--settings") + 1], JSON.stringify({ disableAllHooks: true }), "훅 끔 그대로");
  assert.equal(a[a.indexOf("--model") + 1], "sonnet");
  assert.equal(a[a.indexOf("--resume") + 1], RESUME);
  assert.deepEqual(without(a, "--tools", "--setting-sources"), claudeJobArgv(o), "«MCP 만» 이 아닌 작업과 같다");
  const n = claudeJobArgv({ mcp: true, mcpOnly: true });
  assert.equal(n[n.indexOf("--tools") + 1], "");
  assert.deepEqual(without(n, "--tools", "--setting-sources"), claudeJobArgv({ mcp: true }), "모델 · 이어받기가 없어도");
});

await t("스킬 K1(#6667) claudeJobArgv — 스킬이 깔린 작업은 내장 도구 가운데 스킬 도구 하나만 켜고 본문의 셸 끼워넣기를 끈다 · 단발에는 켜지 않는다 · 안 깔렸으면 종전 그대로", () => {
  const a = claudeJobArgv({ mcp: true, mcpOnly: true, skills: true });
  assert.equal(a[a.indexOf("--tools") + 1], "Skill"); assert.equal(count(a, "--tools"), 1);
  assert.deepEqual(JSON.parse(a[a.indexOf("--settings") + 1]!), { disableAllHooks: true, disableSkillShellExecution: true, disableBundledSkills: true });
  assert.deepEqual(without(a, "--tools", "--settings"), without(claudeJobArgv({ mcp: true, mcpOnly: true }), "--tools", "--settings"));
  const bare = claudeJobArgv({ mcp: false, bare: true, skills: true }); assert.equal(bare[bare.indexOf("--tools") + 1], "", "단발은 글만");
  assert.deepEqual(claudeJobArgv({ mcp: true, mcpOnly: true, skills: false }), claudeJobArgv({ mcp: true, mcpOnly: true }));
  assert.equal(count(claudeJobArgv({ mcp: true, skills: true }), "--tools"), 0, "내장 도구를 쓰는 작업의 도구를 줄이지 않는다");
});

await t("스킬 K2(#6667) 판 — 받은 스킬을 이 작업만의 설정 폴더에 깔고 끝나면 지운다 · 폴더 밖을 가리키는 이름은 버린다 · 사람의 설정 폴더에는 쓰지 않는다", async () => {
  const text = "---\nname: refund-check\n---\n환불", files = [{ path: "skills/refund-check/SKILL.md", text }, ...["../evil", "skills/../../evil", "/etc/evil", "skills//x", "a b/c", ""].map((p) => ({ path: p, text: "x" }))];
  const go = async (name: string, envExtra: Record<string, string>): Promise<{ cfg: string; skills: unknown }> => {
    const record = path.join(tmp, `${name}.json`), g = await gateway({ mode: "ok", timeoutMs: 20_000, record, envExtra, bootExtra: { files } });
    try { assert.equal(await runBoot(g.port), 0); assert.equal(g.seen.results.length, 1); return JSON.parse(fs.readFileSync(record, "utf8")); } finally { await g.close(); }
  };
  const own = await go("k2a", { CLAUDE_CONFIG_DIR: CONFIG_DIR_PLACEHOLDER }); assert.deepEqual(own.skills, { "refund-check": text }); assert.ok(!fs.existsSync(own.cfg)); assert.ok(!fs.existsSync(path.join(path.dirname(path.dirname(own.cfg)), "evil")));
  const home = path.join(tmp, "home-claude"); fs.mkdirSync(home, { recursive: true });
  const person = await go("k2b", { CLAUDE_CONFIG_DIR: home }); assert.equal(person.skills, null); assert.deepEqual(fs.readdirSync(home), []);
});

// ── 컴퓨터를 쓰는 에이전트(#6667 · 상민 2026-12-22 «대화세션이랑 똑같이») ──────────────────────────
//  가짜 하네스 둘째 — 물려받은 환경 · 파일 번호로 온 토큰 · 작업 폴더 · 설정 폴더 · MCP 설정을 적고, 에이전트가 셸로 켜 둔 서버처럼 프로그램 하나를 남긴다.
const FAKE2 = path.join(tmp, "fake-computer.cjs");
fs.writeFileSync(FAKE2, `
const fs = require("fs"), path = require("path"), cp = require("child_process");
const walk = (d, r = "") => !fs.existsSync(d) ? [] : fs.readdirSync(d).flatMap((n) => { const p = path.join(d, n), q = r ? r + "/" + n : n; return fs.statSync(p).isDirectory() ? walk(p, q) : [q]; });
const fd = process.env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR, cfg = process.env.CLAUDE_CONFIG_DIR, mi = process.argv.indexOf("--mcp-config"), pi = process.argv.indexOf("--plugin-dir");
const keep = (o) => { const c = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", ...o }); c.unref(); return c.pid; };
//  셸 도구처럼 새 묶음으로 띄운 셸이 끝난 뒤에도 남는 것(부모가 1번이 된다).
const shell = cp.spawnSync("/bin/sh", ["-c", '"$0" -e "setInterval(() => {}, 1000)" > /dev/null 2>&1 & echo $!', process.execPath], { encoding: "utf8" }), left = keep({}), away = keep({ detached: true }), orphan = Number(shell.stdout);
fs.writeFileSync(path.join(process.cwd(), "made-by-agent.txt"), "x");
fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null, fd: fd ?? null, viaFd: fd ? fs.readFileSync(Number(fd), "utf8") : null, all: JSON.stringify(process.env).includes("SEAT-TOKEN"), childEnv: cp.execFileSync(process.execPath, ["-e", "console.log(JSON.stringify(process.env))"], { encoding: "utf8" }).includes("SEAT-TOKEN"),
  cwd: process.cwd(), cfg, files: cfg ? walk(cfg) : [], plugin: pi > 0 ? walk(process.argv[pi + 1]) : [], pluginDir: pi > 0 ? process.argv[pi + 1] : "/없음", home: String(process.env.HOME).includes("lvly-job-test-") ? walk(process.env.HOME) : [], mcp: mi > 0 ? JSON.parse(fs.readFileSync(process.argv[mi + 1], "utf8")).mcpServers : null, left: [left, away, orphan], me: process.pid }));
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init", session_id: "0a1b2c3d-0000-4000-8000-000000000001", model: "fake-model" });
if (process.env.FAKE_MODE === "hang") setInterval(() => {}, 1000);
else { out({ type: "result", subtype: "success", is_error: false, result: "끝", session_id: "0a1b2c3d-0000-4000-8000-000000000001" }); setTimeout(() => process.exit(0), 200); }
`);
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async (...pids: number[]): Promise<boolean> => { for (let i = 0; i < 60 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 50)); return !pids.some(alive); };
async function computerRun(name: string, o: { mode?: "ok" | "hang"; env?: Record<string, string>; extra?: Record<string, unknown>; boot?: Record<string, string>; cancelAfterTicks?: number } = {}): Promise<{ rec: Record<string, any>; result: Record<string, any> }> {
  const record = path.join(tmp, `${name}.json`);
  const g = await gateway({ mode: o.mode ?? "ok", timeoutMs: 20_000, record, cancelAfterTicks: o.cancelAfterTicks, envExtra: { CLAUDE_CONFIG_DIR: CONFIG_DIR_PLACEHOLDER, ...(o.env ?? {}) },
    bootExtra: { argv: [process.execPath, FAKE2, "--mcp-config", MCP_CONFIG_PLACEHOLDER], computer: {}, cwd: WORK_DIR_PLACEHOLDER, ...(o.extra ?? {}) } });
  try { assert.equal(await runBoot(g.port, o.boot), 0); assert.equal(g.seen.results.length, 1); return { rec: JSON.parse(fs.readFileSync(record, "utf8")), result: g.seen.results[0]! }; } finally { await g.close(); }
}

await t("컴퓨터 C1 claudeJobArgv — 내장 도구를 줄이지 않고, 사람이 앞에 있는 세션의 도구만 뺀다 · 하네스가 설정 파일을 하나도 읽지 않는다 · 배정된 훅만 돌고, 도는 중에 끄지 못한다", () => {
  const a = claudeJobArgv({ mcp: true, system: true, live: true, skills: true, search: true, computer: { hooks: null } });
  //  ★ 셸이 있는 실행은 설정 파일을 고칠 수 있다 — 앞 실행이 남긴 것이든 도는 중에 적은 것이든, 하나라도 읽으면 모델 요청의 주소가 바뀌어 계정의 토큰이 나간다(claudeJobArgv 머리말의 실측).
  assert.equal(count(a, "--tools"), 0); for (const x of [a, claudeJobArgv({ mcp: true, computer: { hooks: null } })]) { assert.equal(count(x, "--setting-sources"), 1); assert.equal(x[x.indexOf("--setting-sources") + 1], ""); }
  assert.equal(a[a.indexOf("--plugin-dir") + 1], PLUGIN_DIR_PLACEHOLDER, "배정된 것은 플러그인 폴더로 준다"); assert.equal(count(claudeJobArgv({ mcp: true, computer: { hooks: null } }), "--plugin-dir"), 0, "배정된 것이 없으면 싣지 않는다"); assert.equal(count(claudeJobArgv({ mcp: true, mcpOnly: true, skills: true }), "--plugin-dir"), 0, "라이블리 도구만 쓰는 작업은 종전 그대로");
  const no = a[a.indexOf("--disallowedTools") + 1]!.split(",");
  for (const x of ["AskUserQuestion", "ExitPlanMode", "ScheduleWakeup", "SendMessage", "RemoteTrigger"]) assert.ok(no.includes(x), x);
  for (const x of ["Bash", "Read", "Edit", "Write", "WebFetch", "WebSearch", "Agent", "Skill"]) assert.ok(!no.includes(x), x);
  assert.deepEqual(JSON.parse(a[a.indexOf("--settings") + 1]!), { disableAllHooks: true }, "배정된 훅이 없으면 어떤 훅도 돌지 않는다");
  const hooks = { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node \"$CLAUDE_CONFIG_DIR/hooks/a.mjs\"" }] }] };
  const h = claudeJobArgv({ mcp: true, computer: { hooks } }); assert.deepEqual(JSON.parse(h[h.indexOf("--settings") + 1]!), { disableAllHooks: false, hooks });
  assert.ok(h.includes("--strict-mcp-config"), "그 컴퓨터에 등록된 다른 MCP 를 물려받지 않는다");
});

await t("컴퓨터 C2 모델 계정의 토큰은 하네스의 환경에도 그 자식의 환경에도 없고, 하네스에게만 닿는 파일 번호로 간다 · 토큰이 없는 작업은 종전 그대로", async () => {
  const { rec } = await computerRun("c2", { env: { CLAUDE_CODE_OAUTH_TOKEN: "SEAT-TOKEN" } });
  assert.deepEqual([rec.token, rec.viaFd, rec.all, rec.childEnv], [null, "SEAT-TOKEN", false, false]); assert.ok(rec.fd);
  const { rec: none } = await computerRun("c2b"); assert.deepEqual([none.token, none.fd], [null, null]);
});

await t("컴퓨터 C3 작업 폴더 자리표면 이 작업만의 빈 폴더에서 돌고, 끝나면 사라진다", async () => {
  const { rec } = await computerRun("c3"), { rec: rec2 } = await computerRun("c3b");
  assert.equal(path.basename(rec.cwd), "work"); assert.notEqual(rec.cwd, rec2.cwd); assert.ok(!fs.existsSync(rec.cwd)); assert.ok(!fs.existsSync(path.join(tmp, "made-by-agent.txt")));
});

await t("컴퓨터 C4 에이전트가 켜 둔 프로그램은 일이 끝날 때도 · 중단할 때도 함께 끊긴다", async () => {
  const { rec } = await computerRun("c4"); assert.ok(rec.left.every((x: number) => x > 1)); assert.ok(await gone(...rec.left, rec.me), "끝난 뒤에도 남아 있다");
  const { rec: rec2, result } = await computerRun("c4b", { mode: "hang", cancelAfterTicks: 2 }); assert.equal(result.stopped, "canceled"); assert.ok(await gone(...rec2.left, rec2.me), "중단한 뒤에도 남아 있다");
  const mine = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", env: { ...process.env, LVLY_JOB_MARK: "남의 것" } }); await computerRun("c4c"); assert.ok(alive(mine.pid!), "이 작업의 것이 아닌 프로그램을 끊었다"); mine.kill("SIGKILL");
});

await t("컴퓨터 C5 배정된 스킬 · 서브에이전트 · 커맨드는 이 작업만의 플러그인 폴더에, 훅 파일은 설정 폴더에 깔린다", async () => {
  const files = [{ path: "skills/refund/SKILL.md", text: "s" }, { path: "agents/reviewer.md", text: "a" }, { path: "commands/daily.md", text: "b" }, { path: "hooks/guard.mjs", text: "c" }, { path: "../../evil", text: "x" }];
  const { rec } = await computerRun("c5", { extra: { files, argv: [process.execPath, FAKE2, "--mcp-config", MCP_CONFIG_PLACEHOLDER, "--plugin-dir", PLUGIN_DIR_PLACEHOLDER] } });
  assert.deepEqual(rec.files, ["hooks/guard.mjs"], "훅의 명령은 설정 폴더의 파일을 가리킨다"); assert.deepEqual(rec.plugin.sort(), [".claude-plugin/plugin.json", "agents/reviewer.md", "commands/daily.md", "skills/refund/SKILL.md"]); assert.ok(!fs.existsSync(rec.pluginDir));
  const { rec: none } = await computerRun("c5b"); assert.deepEqual([none.files, none.plugin], [[], []]);
});

await t("컴퓨터 C6 앞 구간과 작업 폴더가 다르면 대화 기록을 지금 폴더의 이름으로 되돌려 놓는다 · 컴퓨터를 쓰지 않는 작업은 종전 이름 그대로", async () => {
  const conv = "0a1b2c3d-0000-4000-8000-0000000000aa", cfg = "/tmp/lvly-job-old/cfg", file = (p: string, d: string) => ({ p, d: Buffer.from(d).toString("base64") });
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ v: 1, cfg, files: [file(`-home-box-liv-box/${conv}.jsonl`, `ref ${cfg}/projects/-home-box-liv-box/${conv}/tool-results/a.txt end`), file(`-home-box-liv-box/${conv}/tool-results/a.txt`, "결과")] }))).toString("base64");
  const extra = { transcriptRawMax: 1_000_000, transcript: { conv, gz } };
  const { rec } = await computerRun("c6", { extra }), now = rec.cwd.replace(/[^a-zA-Z0-9]/g, "-"); assert.deepEqual(rec.files.sort(), [`projects/${now}/${conv}.jsonl`, `projects/${now}/${conv}/tool-results/a.txt`].sort());
  const { rec: old } = await computerRun("c6b", { extra: { ...extra, computer: undefined, cwd: tmp } }); assert.ok(old.files.every((f: string) => f.startsWith("projects/-home-box-liv-box/")), JSON.stringify(old.files)); fs.rmSync(path.join(tmp, "made-by-agent.txt"), { force: true });
  for (const p of old.left as number[]) try { process.kill(p, "SIGKILL"); } catch { /* 이미 끝났다 */ }   // 컴퓨터를 쓰지 않는 작업은 남은 것을 거두지 않는다(종전 그대로) — 시험이 치운다
});

await t("컴퓨터 C7 브라우저 — 이 컴퓨터에 있을 때만 붙고, 로그인은 그 에이전트의 폴더에 남는다 · 그 자리를 다른 작업이 쓰는 중이면 빈 자리로 연다 · 없으면 없이 돈다", async () => {
  const bin = path.join(tmp, "bin"), exe = path.join(tmp, "chromium"), folder = path.join(tmp, "agents-liv"), profile = path.join(folder, ".lively", "browser"); fs.mkdirSync(bin, { recursive: true }); fs.mkdirSync(profile, { recursive: true }); for (const f of [path.join(bin, "playwright-mcp"), exe]) fs.writeFileSync(f, "#!/bin/sh\n", { mode: 0o755 });
  const on = { boot: { PATH: bin, LVLY_BROWSER: exe }, extra: { cwd: folder, computer: { browser: { keep: true } } } }, dirOf = (r: Record<string, any>): string => r.mcp.browser.args[r.mcp.browser.args.indexOf("--user-data-dir") + 1];
  const { rec } = await computerRun("c7", on); assert.equal(rec.mcp.browser.command, path.join(bin, "playwright-mcp")); assert.equal(dirOf(rec), profile); assert.ok(rec.mcp.browser.args.includes(exe) && rec.mcp.browser.args.includes("--headless")); assert.equal(rec.mcp.lively.url, "x", "라이블리 도구는 그대로"); assert.equal(rec.cwd, fs.realpathSync(folder)); assert.ok(fs.existsSync(path.join(folder, "made-by-agent.txt")), "에이전트의 폴더에 만든 파일은 남는다");
  fs.symlinkSync("host-1234", path.join(profile, "SingletonLock")); const { rec: busy } = await computerRun("c7b", on); assert.notEqual(dirOf(busy), profile); assert.ok(!fs.existsSync(path.dirname(dirOf(busy))));
  const { rec: fresh } = await computerRun("c7c", { ...on, extra: { computer: { browser: { keep: true } } } }); assert.notEqual(dirOf(fresh), profile, "이 작업만의 빈 폴더에서 도는 실행"); assert.ok(!fs.existsSync(dirOf(fresh)));
  const { rec: off } = await computerRun("c7d", { extra: { computer: {} }, boot: on.boot }); assert.equal(off.mcp.browser, undefined, "정책이 열지 않은 실행");
  assert.ok(await gone(...rec.left, ...busy.left, ...off.left), "PATH 가 좁은 작업에서 켜 둔 프로그램이 남았다");
  const empty = path.join(tmp, "empty"); fs.mkdirSync(empty, { recursive: true }); const { rec: none } = await computerRun("c7e", { ...on, boot: { PATH: empty, LVLY_BROWSER: exe } }); assert.equal(none.mcp.browser, undefined, "도구가 없는 컴퓨터"); assert.equal(none.mcp.lively.url, "x");
});

await t("컴퓨터 C8 새 홈에 git 자격을 두고, 사람의 컴퓨터(노드)나 컴퓨터를 쓰지 않는 작업에서는 홈을 건드리지 않는다", async () => {
  const home = [{ path: ".gitconfig", text: "[credential]\n\thelper = store --file={{HOME}}/.lively/git-credentials\n" }, { path: ".lively/git-credentials", text: "https://x:TOKEN@github.com\n" }, { path: ".ssh/id.pub", text: "공개", mode: 0o644 }, { path: "../밖", text: "x" }, { path: "/etc/x", text: "x" }];
  const fresh = (n: string): string => { const d = path.join(tmp, n); fs.mkdirSync(d); return d; }, mode = (p: string): number => fs.statSync(p).mode & 0o777;
  const a = fresh("h1"); const { rec } = await computerRun("c8", { extra: { home }, boot: { HOME: a } }); assert.deepEqual(rec.home.sort(), [".gitconfig", ".lively/git-credentials", ".ssh/id.pub"]); assert.ok(!fs.existsSync(path.join(tmp, "밖")), "홈 밖에 썼다"); assert.ok(fs.readFileSync(path.join(a, ".gitconfig"), "utf8").includes(`store --file=${a}/.lively/git-credentials`)); assert.deepEqual([mode(path.join(a, ".lively/git-credentials")), mode(path.join(a, ".ssh/id.pub")), mode(path.join(a, ".ssh"))], [0o600, 0o644, 0o700]);
  const b = fresh("h2"), dir = fresh("node-dir"); const { rec: node } = await computerRun("c8b", { extra: { home, cwd: JOB_DIR_PLACEHOLDER }, boot: { HOME: b, [JOB_DIR_ENV]: dir } }); assert.deepEqual(fs.readdirSync(b), [], "사람의 홈에 썼다"); assert.equal(node.cwd, fs.realpathSync(dir));
  const c = fresh("h3"); const { rec: plain } = await computerRun("c8c", { extra: { home, computer: undefined, cwd: fresh("plain") }, boot: { HOME: c } }); assert.deepEqual(plain.home, []); for (const p of plain.left as number[]) try { process.kill(p, "SIGKILL"); } catch { /* 이미 끝났다 */ }
});

await t("컴퓨터 C9 에이전트의 폴더가 붙지 않은 자리(그 폴더를 모르는 옛 브로커)면 이 작업만의 빈 폴더에서 돈다", async () => {
  const { rec, result } = await computerRun("c9", { extra: { cwd: "/work/agents/liv-not-here", computer: { browser: { keep: true } } } }); assert.equal(path.basename(rec.cwd), "work"); assert.ok(!fs.existsSync(rec.cwd)); assert.equal(result.result.text, "끝");
});

await t("mcp_only S18 claudeJobArgv — 단발(bare)은 종전처럼 도구 끔 + MCP 없음 · «MCP 만» 이 겹쳐도 `--tools` 는 한 번(그 밖은 단발 인자 그대로 · S23 설정 출처 말고)", () => {
  for (const extra of [{}, { model: "sonnet" }, { resume: RESUME }]) {
    const bare = claudeJobArgv({ ...extra, mcp: false, bare: true });
    const both = claudeJobArgv({ ...extra, mcp: false, bare: true, mcpOnly: true });
    assert.equal(count(both, "--tools"), 1, JSON.stringify(both));
    assert.equal(both[both.indexOf("--tools") + 1], "");
    assert.ok(!both.includes("--mcp-config"), "단발은 MCP 없음");
    assert.deepEqual(without(both, "--setting-sources"), bare, JSON.stringify(extra));
  }
});

await t("mcp_only S19 claudeJobArgv — «MCP 만» 이 아닌 에이전트 작업엔 `--tools` 가 없다(무회귀)", () => {
  for (const o of [{ mcp: true }, { mcp: true, mcpOnly: false }, { mcp: true, mcpOnly: undefined }, { mcp: true, system: true, mcpOnly: false }, { mcp: true, model: "sonnet", resume: RESUME, mcpOnly: false }]) {
    assert.ok(!claudeJobArgv(o).includes("--tools"), JSON.stringify(o));
  }
  assert.deepEqual(claudeJobArgv({ mcp: true, mcpOnly: false }), claudeJobArgv({ mcp: true }), "false 는 안 준 것과 같다");
});

await t("mcp_only S20 claudeJobArgv — 앱 판 지시와 함께 쓰면 지시 파일 자리표 · 설정 출처 user(한 번) · `--tools \"\"` 가 모두 실린다(단발 · MCP 작업 모두)", () => {
  for (const o of [{ mcp: true }, { mcp: false, bare: true }]) {
    const s = claudeJobArgv({ ...o, system: true, mcpOnly: true });
    assert.equal(s[s.indexOf("--append-system-prompt-file") + 1], SYSTEM_PROMPT_PLACEHOLDER, JSON.stringify(o));
    assert.equal(count(s, "--setting-sources"), 1, JSON.stringify(s));
    assert.equal(s[s.indexOf("--setting-sources") + 1], "user", JSON.stringify(o));
    assert.equal(count(s, "--tools"), 1, JSON.stringify(o));
    assert.equal(s[s.indexOf("--tools") + 1], "", JSON.stringify(o));
  }
  const s = claudeJobArgv({ mcp: true, system: true, mcpOnly: true });
  assert.equal(s[s.indexOf("--mcp-config") + 1], MCP_CONFIG_PLACEHOLDER);
  assert.deepEqual(without(s, "--tools"), claudeJobArgv({ mcp: true, system: true }), "지시 인자는 지시만 있을 때와 같다");
});

await t("mcp_only S23 claudeJobArgv — «MCP 만» 은 앱 판 지시가 없어도 `--setting-sources user`(작업 폴더 설정이 명령을 못 돌리게) · 지시와 함께면 한 번 · 지시만이면 종전대로 · 둘 다 없으면 없다", () => {
  const cases: Array<[Parameters<typeof claudeJobArgv>[0], number]> = [
    [{ mcp: true, mcpOnly: true }, 1],
    [{ mcp: true, mcpOnly: true, model: "sonnet", resume: RESUME }, 1],
    [{ mcp: true, mcpOnly: true, system: true }, 1],
    [{ mcp: false, bare: true, mcpOnly: true }, 1],
    [{ mcp: false, bare: true, mcpOnly: true, system: true }, 1],
    [{ mcp: true, system: true }, 1],
    [{ mcp: true }, 0],
    [{ mcp: true, mcpOnly: false }, 0],
    [{ mcp: false, bare: true }, 0],
  ];
  for (const [o, want] of cases) {
    const a = claudeJobArgv(o);
    assert.equal(count(a, "--setting-sources"), want, `${JSON.stringify(o)} → ${JSON.stringify(a)}`);
    if (want) assert.equal(a[a.indexOf("--setting-sources") + 1], "user", JSON.stringify(o));
  }
});

await t("mcp_only S17·S23 판(진짜 노드) — 받은 하네스 인자의 `--tools` 와 빈 문자열 · 설정 출처를 빠뜨리지 않고 넘긴다 · 라이블리 MCP 는 자리표 대신 0600 파일로", async () => {
  const record = path.join(tmp, "mo1.json");
  const harness = claudeJobArgv({ mcp: true, mcpOnly: true }).slice(1);   // 판이 받는 그대로(맨 앞 claude 만 가짜 하네스로)
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record, bootExtra: { argv: [process.execPath, FAKE, ...harness] } });
  try {
    assert.equal(await runBoot(g.port), 0);
    const h = JSON.parse(fs.readFileSync(record, "utf8"));
    const at = h.argv.indexOf("--tools");
    assert.ok(at >= 0, JSON.stringify(h.argv));
    assert.equal(h.argv[at + 1], "", "빈 인자가 빠지면 다음 인자가 도구 목록이 된다");
    assert.equal(h.argv[h.argv.indexOf("--setting-sources") + 1], "user");
    assert.equal(h.argv.length, harness.length, "인자 수 그대로");
    assert.notEqual(h.argv[h.argv.indexOf("--mcp-config") + 1], MCP_CONFIG_PLACEHOLDER);
    assert.deepEqual(JSON.parse(h.mcp), { mcpServers: { lively: { type: "http", url: "x" } } });
    assert.equal(h.mcpMode, 0o600);
    assert.equal(g.seen.results.length, 1);
  } finally { await g.close(); }
});

// ── 앱 AI 실행의 생각 깊이(effort — 하네스 `claude -p --effort <level>`) — 하네스 인자 ──
//  이게 틀리면: 앱이 준 깊이가 하네스에 안 닿아 모든 판이 기본 깊이로 돌거나(깊이를 견주는 앱의 비교가 거짓이 된다), 목록 밖 글이 하네스 인자로 들어간다.
const EFFORT_SHAPES: Array<Parameters<typeof claudeJobArgv>[0]> = [
  { mcp: true }, { mcp: true, model: "sonnet", resume: RESUME }, { mcp: false, bare: true }, { mcp: true, mcpOnly: true, system: true }, { mcp: false, bare: true, mcpOnly: true },
];

await t("effort E1 claudeJobArgv — 준 값은 `--effort <값>` 한 쌍(다섯 값 모두 · 단발 · «MCP 만» · 지시 · 모델 · 이어받기와 함께) · 그 밖의 인자는 종전 그대로", () => {
  assert.deepEqual([...EFFORT_LEVELS], ["low", "medium", "high", "xhigh", "max"], "claude 2.1.316 `--effort` 가 받는 다섯 값");
  for (const effort of EFFORT_LEVELS) {
    for (const o of EFFORT_SHAPES) {
      const a = claudeJobArgv({ ...o, effort });
      const what = `${effort} ${JSON.stringify(o)} → ${JSON.stringify(a)}`;
      assert.equal(count(a, "--effort"), 1, what);
      assert.equal(a[a.indexOf("--effort") + 1], effort, what);
      assert.deepEqual(without(a, "--effort"), claudeJobArgv(o), `effort 말고는 같다 — ${what}`);
    }
  }
});

await t("effort E2 claudeJobArgv — 안 주면(생략 · null · 빈 글) `--effort` 가 없다(하네스 기본 · 무회귀)", () => {
  for (const effort of [undefined, null, ""]) {
    for (const o of EFFORT_SHAPES) {
      const a = claudeJobArgv({ ...o, effort });
      assert.ok(!a.includes("--effort"), `${JSON.stringify(effort)} ${JSON.stringify(o)} → ${JSON.stringify(a)}`);
      assert.deepEqual(a, claudeJobArgv(o));
    }
  }
});

await t("effort E3 claudeJobArgv — 목록 밖 값은 던진다(다른 낱말 · 대문자 · 앞뒤 공백 · 플래그 · 숫자 · 셸 글자)", () => {
  for (const bad of ["ultra", "HIGH", "Max", " high", "high ", "--dangerously-skip-permissions", "-p", "max;rm -rf /", "1", "high,max"]) {
    assert.throws(() => claudeJobArgv({ mcp: true, effort: bad }), /effort/, JSON.stringify(bad));
    assert.throws(() => claudeJobArgv({ mcp: false, bare: true, effort: bad }), /effort/, `단발도 — ${JSON.stringify(bad)}`);
  }
});

await t("effort E4 판(진짜 노드) — 받은 하네스 인자의 `--effort <값>` 을 빠뜨리지 않고 그대로 하네스에 넘긴다", async () => {
  const record = path.join(tmp, "ef1.json");
  const harness = claudeJobArgv({ mcp: true, model: "sonnet", effort: "xhigh" }).slice(1);   // 판이 받는 그대로(맨 앞 claude 만 가짜 하네스로)
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record, bootExtra: { argv: [process.execPath, FAKE, ...harness] } });
  try {
    assert.equal(await runBoot(g.port), 0);
    const h = JSON.parse(fs.readFileSync(record, "utf8"));
    assert.equal(count(h.argv, "--effort"), 1, JSON.stringify(h.argv));
    assert.equal(h.argv[h.argv.indexOf("--effort") + 1], "xhigh");
    assert.equal(h.argv[h.argv.indexOf("--model") + 1], "sonnet");
    assert.equal(h.argv.length, harness.length, "인자 수 그대로");
    assert.equal(g.seen.results.length, 1);
  } finally { await g.close(); }
});

await t("R6 결과를 올리는 동안에도 박동한다 — 게이트웨이가 결과를 늦게 받아도 «응답 없음» 으로 끊기지 않게", async () => {
  const record = path.join(tmp, "r6.json");
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, resultDelayMs: 1_200, record });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(g.seen.results.length, 1);
    const sent = g.seen.resultAt[0]!;
    const during = g.seen.tickAt.filter((at) => at > sent && at < sent + 1_200).length;
    assert.ok(during >= 3, `결과를 기다리는 1.2초 동안 박동 ${during}번(박동 간격 150ms)`);
  } finally { await g.close(); }
});

/** 진짜 부트를 **원문 그대로**(포트 자리를 바꾸지 않고) — 박스 위 판처럼 포트 · 워크스페이스를 env 로 준다(#5082). */
function runBootEnv(env: Record<string, string>): Promise<number | null> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["-e", BOOT_SOURCE], { cwd: tmp, env: { ...process.env, [JOB_ID_ENV]: "1", [JOB_BOOT_ENV]: "BOOT-SECRET", ...env }, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; });
    const kill = setTimeout(() => { p.kill("SIGKILL"); }, 30_000);
    p.on("close", (code) => { clearTimeout(kill); if (code !== 0) console.log(`  (부트 stderr: ${err.slice(0, 300)})`); resolve(code); });
  });
}

await t("#5082 F2·F3·F4 포트 · 워크스페이스 env — 부트 · 박동 · 결과가 모두 그 포트로 · 모든 콜백에 x-lively-workspace · 하네스는 그 env 를 안 받는다", async () => {
  const record = path.join(tmp, "p1.json");
  //  본체도 원문 그대로 준다 — 본체가 env 의 포트를 따라오지 못하면 박동 · 결과가 8080 으로 가서 이 게이트웨이에 안 닿는다.
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record, runnerCode: RUNNER_SOURCE });
  try {
    assert.equal(await runBootEnv({ [JOB_PORT_ENV]: String(g.port), [JOB_WS_ENV]: "acme" }), 0);
    assert.equal(g.seen.boot, 1);
    assert.ok(g.seen.ticks.length >= 1, `박동 ${g.seen.ticks.length}`);
    assert.equal(g.seen.results.length, 1, "결과가 그 포트로 왔다");
    assert.ok(g.seen.ws.length >= 3, JSON.stringify(g.seen.ws));
    for (const x of g.seen.ws) assert.equal(x.ws, "acme", `머리 없는 콜백: ${x.url}`);
    const h = JSON.parse(fs.readFileSync(record, "utf8"));
    assert.deepEqual(h.env, { boot: null, id: null, extra: "1", port: null, ws: null }, "작업 내부 env 는 하네스에 안 간다");
  } finally { await g.close(); }
});

await t("#5082 F2 포트 env 만(워크스페이스 없음) — 그 포트로 가고 머리는 싣지 않는다", async () => {
  const record = path.join(tmp, "p2.json");
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record, runnerCode: RUNNER_SOURCE });
  try {
    assert.equal(await runBootEnv({ [JOB_PORT_ENV]: String(g.port) }), 0);
    assert.equal(g.seen.results.length, 1);
    assert.ok(g.seen.ws.every((x) => x.ws === undefined), JSON.stringify(g.seen.ws));
  } finally { await g.close(); }
});

// ── #5101 API 키 작업의 대화 기록 묶음 — 판이 올리고(T1 · T2 · T4) · 되돌려 놓는다(T3) — 태스크 #5101 · 지식 app-ai-run-resume-asbuilt-5101 ──
const KEY_ENV = { CLAUDE_CONFIG_DIR: CONFIG_DIR_PLACEHOLDER, FAKE_TRANSCRIPT: "1" };
const SID = "0a1b2c3d-0000-4000-8000-000000000001";
type Bundle = { v: number; cfg: string; files: Array<{ p: string; d: string }> };
const unbundle = (gz: Buffer): Bundle => JSON.parse(zlib.gunzipSync(gz).toString("utf8")) as Bundle;
const bundleB64 = (b: Bundle): string => zlib.gzipSync(Buffer.from(JSON.stringify(b), "utf8")).toString("base64");
const b64 = (t: string): string => Buffer.from(t, "utf8").toString("base64");

await t("T1(#5101) API 키 작업 — 끝나면 설정 폴더 projects/ 아래 파일 전부(대화 파일 · 큰 도구 결과 파일)를 묶어 결과보다 먼저 올린다(콜백 비밀 · 대화 id 머리) · 설정 폴더는 지운다", async () => {
  const record = path.join(tmp, "t1.json");
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record, envExtra: KEY_ENV, bootExtra: { transcriptMax: 1_000_000, transcriptRawMax: 10_000_000 } });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(g.seen.transcripts.length, 1, "한 번");
    const tr = g.seen.transcripts[0]!;
    assert.equal(tr.auth, "Bearer CALLBACK-SECRET"); assert.equal(tr.type, "application/gzip");
    assert.equal(tr.conv, SID, "하네스가 밝힌 대화 id");
    const h = JSON.parse(fs.readFileSync(record, "utf8"));
    const b = unbundle(tr.body);
    assert.equal(b.v, 1); assert.equal(b.cfg, h.cfg, "이 작업의 설정 폴더 경로(되돌릴 때 바꿔 쓸 앞자리)");
    const files = Object.fromEntries(b.files.map((f) => [f.p, Buffer.from(f.d, "base64").toString("utf8")]));
    assert.deepEqual(Object.keys(files).sort(), [`-fake-cwd/${SID}.jsonl`, `-fake-cwd/${SID}/tool-results/big.txt`],
      "projects/ 기준 상대 경로 · 큰 도구 결과 파일까지 — 링크(파일 · 폴더) · 꼴 밖 이름은 싣지 않는다");
    assert.match(files[`-fake-cwd/${SID}.jsonl`]!, /saved to \//); assert.equal(files[`-fake-cwd/${SID}/tool-results/big.txt`], "큰 결과");
    assert.equal(g.seen.results.length, 1);
    assert.ok(tr.at <= g.seen.resultAt[0]!, "결과보다 먼저(결과가 곧바로 같은 대화를 잇는 작업을 낳을 수 있다)");
    assert.ok(typeof h.cfg === "string" && h.cfg !== CONFIG_DIR_PLACEHOLDER, "자리표가 이 작업만의 폴더로 바뀌었다");
    assert.ok(!fs.existsSync(h.cfg), "끝나면 설정 폴더를 지운다");
    assert.equal(g.seen.results[0]!.transcript_note, null, "올렸으면 까닭이 없다");
  } finally { await g.close(); }
});

await t("T2(#5101) 올리기가 꺼진 작업(구독 — 대화는 홈에 남는다 · 보관 꺼짐) — 설정 폴더에 대화가 있어도 올리지 않는다 · 결과는 그대로", async () => {
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "t2.json"), envExtra: KEY_ENV });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(g.seen.transcripts.length, 0);
    assert.equal(g.seen.results.length, 1);
  } finally { await g.close(); }
});

await t("T3(#5101) 이어받는 작업 — 받은 묶음을 하네스를 띄우기 전에 설정 폴더 projects/ 아래 원래 자리에 되돌리고, 대화 파일 속 앞 작업의 설정 폴더 경로를 이 작업의 것으로 바꾼다 · 위험한 경로 · 꼴 밖 대화 id · 풀면 상한 초과는 안 놓는다", async () => {
  const CONV_R = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const OLD = "/tmp/lvly-job-OLD123/cfg";
  const prev: Bundle = { v: 1, cfg: OLD, files: [
    { p: `-fake-cwd/${CONV_R}.jsonl`, d: b64(`앞 대화 Output has been saved to ${OLD}/projects/-fake-cwd/${CONV_R}/tool-results/r.txt end\n`) },
    { p: `-fake-cwd/${CONV_R}/tool-results/r.txt`, d: b64("앞 작업의 큰 결과") },
    { p: "../../evil.txt", d: b64("밖으로") },
    { p: "-fake-cwd/../../../evil2.txt", d: b64("밖으로") },
  ] };
  const r1 = path.join(tmp, "t3.json");
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: r1, envExtra: { ...KEY_ENV, FAKE_RESUME_CONV: CONV_R },
    bootExtra: { transcriptMax: 1_000_000, transcriptRawMax: 1_000_000, transcript: { conv: CONV_R, gz: bundleB64(prev) } } });
  try {
    assert.equal(await runBoot(g.port), 0);
    const h = JSON.parse(fs.readFileSync(r1, "utf8"));
    assert.ok(typeof h.restored === "string" && h.restored.startsWith("앞 대화"), "하네스가 뜰 때 그 대화 파일이 있다");
    assert.ok(!h.restored.includes(OLD) && h.restored.includes(`${h.cfg}/projects/-fake-cwd/${CONV_R}/tool-results/r.txt`), "앞 작업의 경로를 이 작업의 경로로 바꿔 썼다");
    assert.equal(h.restoredRef, "앞 작업의 큰 결과", "안내가 가리키는 큰 결과 파일이 그 자리에 있다(이어받은 AI 가 다시 읽는다)");
    assert.deepEqual(h.strays, [], "위험한 경로(..)는 설정 폴더 밖에 아무것도 쓰지 않는다");
    assert.equal(g.seen.results.length, 1);
    //  이어받은 작업이 올리는 묶음엔 되돌린 앞 대화 · 큰 결과도 담긴다(손자 작업이 같은 길로 잇는다).
    const up = unbundle(g.seen.transcripts[0]!.body).files.map((f) => f.p).sort();
    assert.ok(up.includes(`-fake-cwd/${CONV_R}.jsonl`) && up.includes(`-fake-cwd/${CONV_R}/tool-results/r.txt`) && up.includes(`-fake-cwd/${SID}.jsonl`), JSON.stringify(up));
  } finally { await g.close(); }
  const r2 = path.join(tmp, "t3b.json");
  const g2 = await gateway({ mode: "ok", timeoutMs: 20_000, record: r2, envExtra: { ...KEY_ENV, FAKE_RESUME_CONV: CONV_R },
    bootExtra: { transcriptMax: 1_000_000, transcript: { conv: "../../evil", gz: bundleB64(prev) } } });
  try {
    assert.equal(await runBoot(g2.port), 0);
    assert.equal(JSON.parse(fs.readFileSync(r2, "utf8")).restored, null, "대화 id 꼴이 아니면 묶음을 풀지 않는다");
    assert.equal(g2.seen.results.length, 1, "그래도 하네스는 돌고 결과를 올린다(하네스가 «대화 없음» 을 낼 것이다)");
  } finally { await g2.close(); }
  const r3 = path.join(tmp, "t3c.json");
  const g3 = await gateway({ mode: "ok", timeoutMs: 20_000, record: r3, envExtra: { ...KEY_ENV, FAKE_RESUME_CONV: CONV_R },
    bootExtra: { transcriptMax: 1_000_000, transcriptRawMax: 50, transcript: { conv: CONV_R, gz: bundleB64(prev) } } });
  try {
    assert.equal(await runBoot(g3.port), 0);
    assert.equal(JSON.parse(fs.readFileSync(r3, "utf8")).restored, null, "풀면 상한을 넘는 묶음(압축 폭탄)은 안 놓는다");
    const why3 = String((g3.seen.results[0] as Record<string, unknown>).transcript_note);
    assert.match(why3, /transcript restore/, "까닭을 결과 보고의 transcript_note 에(게이트웨이가 작업 번호와 함께 로그로)");
    assert.doesNotMatch(String((g3.seen.results[0] as Record<string, unknown>).stderr_tail), /transcript/, "stderr_tail 엔 섞지 않는다(실패 글이 끝 세 줄을 쓴다)");
    assert.doesNotMatch(why3, /되돌릴 크기/, "푸는 도중에 멈춘다 — 다 풀어 메모리에 올린 뒤 세지 않는다(쓰는 총량 상한은 그 뒤의 둘째 막이)");
  } finally { await g3.close(); }
});

await t("T3d(#5101) 되돌리기 — 모르는 묶음 형식(v 1 이 아님)은 안 놓는다 · 경로를 바꿔 쓰며 늘어난 총량이 풀린 상한을 넘으면 거기서 멈춘다(까닭은 결과에)", async () => {
  const CONV_R = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const r1 = path.join(tmp, "t3d.json");
  const v2: Bundle = { v: 2, cfg: "/old/cfg", files: [{ p: `-fake-cwd/${CONV_R}.jsonl`, d: b64("앞 대화\n") }] };
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: r1, envExtra: { ...KEY_ENV, FAKE_RESUME_CONV: CONV_R },
    bootExtra: { transcriptMax: 1_000_000, transcript: { conv: CONV_R, gz: bundleB64(v2) } } });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(JSON.parse(fs.readFileSync(r1, "utf8")).restored, null, "모르는 형식은 놓지 않는다");
    assert.match(String(g.seen.results[0]!.transcript_note), /transcript restore: 묶음 형식\(v 2\)을 모른다/);
  } finally { await g.close(); }
  //  앞 설정 폴더 경로가 짧으면(«/a») 바꿔 쓸 때마다 수십 배로 는다 — 3천 바이트 상한에서 «/a/» 300 번(900 바이트)은 넘친다.
  const r2 = path.join(tmp, "t3e.json");
  const grow: Bundle = { v: 1, cfg: "/a", files: [{ p: `-fake-cwd/${CONV_R}.jsonl`, d: b64("/a/".repeat(300)) }] };
  const g2 = await gateway({ mode: "ok", timeoutMs: 20_000, record: r2, envExtra: { ...KEY_ENV, FAKE_RESUME_CONV: CONV_R },
    bootExtra: { transcriptMax: 1_000_000, transcriptRawMax: 3000, transcript: { conv: CONV_R, gz: bundleB64(grow) } } });
  try {
    assert.equal(await runBoot(g2.port), 0);
    assert.equal(JSON.parse(fs.readFileSync(r2, "utf8")).restored, null, "넘치는 파일은 쓰지 않는다");
    assert.match(String(g2.seen.results[0]!.transcript_note), /transcript restore: 되돌릴 크기가 상한\(3000\)을 넘는다/);
  } finally { await g2.close(); }
  //  전부 아니면 없음(격리 리뷰) — 대화 파일(작음) · 늘어나는 하위 에이전트 대화 · 큰 결과 파일 셋 중 둘째에서 넘치면 첫째도 놓지 않는다(반쪽 대화로 잇지 않는다).
  const r3 = path.join(tmp, "t3e3.json");
  const three: Bundle = { v: 1, cfg: "/a", files: [
    { p: `-fake-cwd/${CONV_R}.jsonl`, d: b64("앞 대화 Output has been saved to /a/projects/-fake-cwd/" + CONV_R + "/tool-results/r.txt end\n") },
    { p: `-fake-cwd/${CONV_R}/subagents/agent-1.jsonl`, d: b64("/a/".repeat(1000)) },
    { p: `-fake-cwd/${CONV_R}/tool-results/r.txt`, d: b64("큰 결과") },
  ] };
  const g3 = await gateway({ mode: "ok", timeoutMs: 20_000, record: r3, envExtra: { ...KEY_ENV, FAKE_RESUME_CONV: CONV_R },
    bootExtra: { transcriptMax: 1_000_000, transcriptRawMax: 20_000, transcript: { conv: CONV_R, gz: bundleB64(three) } } });
  try {
    assert.equal(await runBoot(g3.port), 0);
    const h3 = JSON.parse(fs.readFileSync(r3, "utf8"));
    assert.equal(h3.restored, null, "첫 파일(대화)도 놓지 않았다");
    assert.match(String(g3.seen.results[0]!.transcript_note), /되돌릴 크기가 상한\(20000\)/);
  } finally { await g3.close(); }
  //  쓰다가 실패해도(이름 겹침 — 파일 x 아래에 x/y.txt · 디스크 가득과 같은 자리) 반쯤 놓인 것을 남기지 않는다(격리 리뷰) — 앞서 쓴 대화 파일까지 지운다.
  const r4 = path.join(tmp, "t3e4.json");
  const clash: Bundle = { v: 1, cfg: "/old/cfg", files: [
    { p: `-fake-cwd/${CONV_R}.jsonl`, d: b64("앞 대화\n") },
    { p: "-fake-cwd/x", d: b64("파일") },
    { p: "-fake-cwd/x/y.txt", d: b64("파일 아래") },
  ] };
  const g4 = await gateway({ mode: "ok", timeoutMs: 20_000, record: r4, envExtra: { ...KEY_ENV, FAKE_RESUME_CONV: CONV_R },
    bootExtra: { transcriptMax: 1_000_000, transcript: { conv: CONV_R, gz: bundleB64(clash) } } });
  try {
    assert.equal(await runBoot(g4.port), 0);
    assert.equal(JSON.parse(fs.readFileSync(r4, "utf8")).restored, null, "앞서 쓴 대화 파일도 지웠다");
    assert.match(String(g4.seen.results[0]!.transcript_note), /transcript restore: /);
  } finally { await g4.close(); }
});

await t("T4(#5101) 압축한 묶음이 상한을 넘거나 · 풀린 크기가 상한에 가까우면(읽기 전에 잰다) — 올리지 않는다 · 결과는 올린다", async () => {
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "t4.json"), envExtra: { ...KEY_ENV, FAKE_BIG: "1" }, bootExtra: { transcriptMax: 1_000 } });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(g.seen.transcripts.length, 0, "압축 상한");
    assert.equal(g.seen.results.length, 1);
    assert.match(String(g.seen.results[0]!.transcript_note), /transcript skipped: 압축 \d+ > 1000/, "까닭을 결과 보고에 한 줄(격리 리뷰)");
    assert.doesNotMatch(String(g.seen.results[0]!.stderr_tail), /transcript/);
  } finally { await g.close(); }
  const g2 = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "t4b.json"), envExtra: { ...KEY_ENV, FAKE_BIG: "1" }, bootExtra: { transcriptMax: 10_000_000, transcriptRawMax: 50_000 } });
  try {
    assert.equal(await runBoot(g2.port), 0);
    assert.equal(g2.seen.transcripts.length, 0, "64KB 대화 > 풀린 상한 50KB 의 70% — 읽지 않고 건너뛴다");
    assert.equal(g2.seen.results.length, 1);
    assert.match(String(g2.seen.results[0]!.transcript_note), /transcript skipped: 풀린 크기 \d+ > 35000/);
  } finally { await g2.close(); }
});

await t("T4c(#5101) 파일이 상한(2000)보다 많으면 올리지 않는다 · 게이트웨이가 보고를 거절하거나(4xx · 다시 보내지 않음) 받지 않으면 그 까닭을 결과에 남긴다", async () => {
  const g = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "t4c.json"), envExtra: { ...KEY_ENV, FAKE_MANY: "1" }, bootExtra: { transcriptMax: 1_000_000 } });
  try {
    assert.equal(await runBoot(g.port), 0);
    assert.equal(g.seen.transcripts.length, 0);
    assert.match(String(g.seen.results[0]!.transcript_note), /transcript skipped: 파일이 너무 많다\(2000 초과\)/);
  } finally { await g.close(); }
  const g2 = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "t4d.json"), envExtra: KEY_ENV, bootExtra: { transcriptMax: 1_000_000 }, transcriptStatus: 400 });
  try {
    assert.equal(await runBoot(g2.port), 0);
    assert.equal(g2.seen.transcripts.length, 1, "4xx 는 다시 보내지 않는다");
    assert.match(String(g2.seen.results[0]!.transcript_note), /transcript upload: 400/);
  } finally { await g2.close(); }
  const g3 = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "t4e.json"), envExtra: KEY_ENV, bootExtra: { transcriptMax: 1_000_000 }, transcriptNotStored: true });
  try {
    assert.equal(await runBoot(g3.port), 0);
    assert.match(String(g3.seen.results[0]!.transcript_note), /transcript upload: 새로 받지 않았다/);
  } finally { await g3.close(); }
});

await t("T6(#5082) 구독 작업의 대화를 묶음으로 잇는 작업(transcriptRawMax · 빈 설정 폴더 자리표 없음)인데 설정 폴더의 projects/ 가 따로 붙은 자리(도커 실행면이 덮은 tmpfs)가 아니다 — 그 사람의 진짜 대화 폴더다: 하네스를 띄우지 않고(stage runner · 5) · 되돌리지도 · 비우지도 않는다(보관을 꺼 올리기 칸이 없어도 같다) / 묶음 칸이 없는 구독 작업은 종전대로 돈다", async () => {
  //  되돌릴 묶음 — 꼴은 맞다(T3 와 같은 모양). 따로 붙은 자리가 아니니 놓으면 안 된다(놓다 실패하면 비우는 길이 그 사람의 대화를 지운다).
  const prev: Bundle = { v: 1, cfg: "/old/cfg", files: [{ p: `-fake-cwd/${SID}.jsonl`, d: b64("앞 대화") }] };
  const cases: Array<[string, Record<string, unknown>]> = [
    ["resume", { transcriptMax: 1_000_000, transcriptRawMax: 10_000_000, transcript: { conv: SID, gz: bundleB64(prev) } }],
    ["keep0", { transcriptRawMax: 10_000_000 }],
  ];
  for (const [k, extra] of cases) {
    const cfg = path.join(tmp, `t6-${k}-claude`);
    const other = path.join(cfg, "projects", "-other-cwd");
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, "앞_사람의_대화.jsonl"), "앞 사람의 질문");
    const record = path.join(tmp, `t6-${k}.json`);
    const g = await gateway({ mode: "ok", timeoutMs: 20_000, record, envExtra: { CLAUDE_CONFIG_DIR: cfg, FAKE_TRANSCRIPT: "1", FAKE_RESUME_CONV: SID }, bootExtra: extra });
    try {
      assert.equal(await runBoot(g.port), 5, k);
      assert.equal(g.seen.failed.length, 1, k);
      assert.equal(g.seen.failed[0]!.body.stage, "runner", k);
      assert.match(String(g.seen.failed[0]!.body.message), /대화 자리\(projects\/\)가 이 작업만의 자리로 덮여 있지 않아/, k);
      assert.ok(!fs.existsSync(record), `${k}: 하네스를 띄우지 않았다`);
      assert.equal(g.seen.transcripts.length + g.seen.results.length + g.seen.ticks.length, 0, k);
      assert.equal(fs.readFileSync(path.join(other, "앞_사람의_대화.jsonl"), "utf8"), "앞 사람의 질문", `${k}: 그 사람의 대화를 지우지 않는다`);
      assert.deepEqual(fs.readdirSync(path.join(cfg, "projects")), ["-other-cwd"], `${k}: 되돌리지 않았다`);
    } finally { await g.close(); fs.rmSync(cfg, { recursive: true, force: true }); }
  }
  //  묶음 칸이 없는 구독 작업(매니지드 · 박스 위 — 대화가 홈에 남는다)은 종전대로 돌고, 그 projects/ 를 올리지 않는다.
  const cfg3 = path.join(tmp, "t6-home-claude");
  fs.mkdirSync(path.join(cfg3, "projects", "-other-cwd"), { recursive: true });
  fs.writeFileSync(path.join(cfg3, "projects", "-other-cwd", "a.jsonl"), "앞 사람의 질문");
  const g3 = await gateway({ mode: "ok", timeoutMs: 20_000, record: path.join(tmp, "t6-home.json"), envExtra: { CLAUDE_CONFIG_DIR: cfg3, FAKE_TRANSCRIPT: "1" } });
  try {
    assert.equal(await runBoot(g3.port), 0);
    assert.equal(g3.seen.results.length, 1);
    assert.equal(g3.seen.transcripts.length, 0);
    assert.equal(fs.readFileSync(path.join(cfg3, "projects", "-other-cwd", "a.jsonl"), "utf8"), "앞 사람의 질문");
  } finally { await g3.close(); fs.rmSync(cfg3, { recursive: true, force: true }); }
});

await t("T7(#5082) 도커 실행면이 덮은 projects/(설정 폴더와 다른 장치 — 리눅스 /dev/shm 으로 흉내) — 구독 작업도 받은 묶음을 그 자리에 되돌리고 끝에 그 자리를 올린다 · 그 계정의 설정 폴더는 지우지 않는다", async () => {
  if (process.platform !== "linux" || !fs.existsSync("/dev/shm")) { console.log("  (건너뜀 — 리눅스 /dev/shm 이 없다 · CI 가 잰다)"); return; }
  const cfg = path.join(tmp, "t7-claude");
  fs.mkdirSync(cfg, { recursive: true });
  const shm = fs.mkdtempSync("/dev/shm/lvly-t7-");
  fs.symlinkSync(shm, path.join(cfg, "projects"));
  try {
    if (fs.statSync(path.join(cfg, "projects")).dev === fs.statSync(cfg).dev) { console.log("  (건너뜀 — /dev/shm 이 설정 폴더와 같은 장치)"); return; }
    const CONV_R = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const prev: Bundle = { v: 1, cfg: "/old/cfg", files: [{ p: `-fake-cwd/${CONV_R}.jsonl`, d: b64("앞 대화 R7\n") }] };
    const record = path.join(tmp, "t7.json");
    const g = await gateway({ mode: "ok", timeoutMs: 20_000, record, envExtra: { CLAUDE_CONFIG_DIR: cfg, FAKE_TRANSCRIPT: "1", FAKE_RESUME_CONV: CONV_R },
      bootExtra: { transcriptMax: 1_000_000, transcriptRawMax: 10_000_000, transcript: { conv: CONV_R, gz: bundleB64(prev) } } });
    try {
      assert.equal(await runBoot(g.port), 0);
      const h = JSON.parse(fs.readFileSync(record, "utf8"));
      assert.ok(typeof h.restored === "string" && h.restored.startsWith("앞 대화 R7"), "하네스가 뜰 때 앞 대화가 그 자리에 있다");
      assert.equal(g.seen.transcripts.length, 1, "끝에 올렸다");
      const up = unbundle(g.seen.transcripts[0]!.body);
      assert.equal(up.cfg, cfg, "이 작업의 설정 폴더(다음 작업이 되돌릴 때 바꿔 쓸 앞자리)");
      const ps = up.files.map((f) => f.p).sort();
      assert.ok(ps.includes(`-fake-cwd/${CONV_R}.jsonl`) && ps.includes(`-fake-cwd/${SID}.jsonl`), JSON.stringify(ps));
      assert.equal(g.seen.results.length, 1);
      assert.equal(g.seen.results[0]!.transcript_note, null);
      assert.ok(fs.existsSync(path.join(cfg, "projects")), "그 계정의 설정 폴더는 지우지 않는다");
    } finally { await g.close(); }
  } finally { fs.rmSync(cfg, { recursive: true, force: true }); fs.rmSync(shm, { recursive: true, force: true }); }
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`# ${pass} pass`);
