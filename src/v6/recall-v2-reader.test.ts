// 자동 소환 v2(#6183) 읽는 모델 · 설정 시험 — 사양: 자격 고르기 순서 · 구독은 요청한 본인 것만 · `claude -p` 는 도구 없이 허용목록 환경으로 · 실패는 던지지 않는다.
//  `claude -p` 는 가짜 실행 파일로 띄워 «무엇으로 불렸나(인자 · 환경 · 표준입력 · 폴더)» 를 부작용으로 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_CONCURRENCY, CLAUDE_ARGS, READER_MODEL, SUBSCRIPTION_CONCURRENCY, type ReaderDeps,
  parseCliResult, planReader, runClaudeCli, runReader,
} from "./recall-v2-reader.js";
import { parseRecallV2Config } from "./recall-v2-config.js";

// ── 설정 ─────────────────────────────────────────────────────────────────────
test("설정 — 빈 칸 · 배열 · 모르는 값은 그 칸만 기본값(off · auto)", () => {
  for (const v of [null, undefined, [], "on", 3]) assert.deepEqual(parseRecallV2Config(v), { mode: "off", reader: "auto", immediate_gap: 0.025 });
  assert.deepEqual(parseRecallV2Config({ mode: "on", reader: "api_key" }), { mode: "on", reader: "api_key", immediate_gap: 0.025 });
  assert.deepEqual(parseRecallV2Config({ mode: "켜기", reader: "subscription" }), { mode: "off", reader: "subscription", immediate_gap: 0.025 });
  assert.deepEqual(parseRecallV2Config({ mode: "shadow", reader: "gpt" }), { mode: "shadow", reader: "auto", immediate_gap: 0.025 });
});

// ── 자격 고르기 ───────────────────────────────────────────────────────────────
function deps(o: { key?: string | null; ws?: string | null; tokens?: Record<string, string>; bin?: string | null; throwKey?: boolean } = {}) {
  const calls: string[] = [];
  const d: ReaderDeps = {
    apiKey: async () => { calls.push("key"); if (o.throwKey) throw new Error("금고"); return o.key ?? null; },
    apiWorkspaceId: async () => o.ws ?? null,
    memberToken: async (m) => { calls.push(`token:${m}`); return o.tokens?.[m] ?? null; },
    claudeBin: () => (o.bin === undefined ? "/bin/claude" : o.bin),
  };
  return { d, calls };
}

test("자격 — none 이면 아무것도 안 본다", async () => {
  const { d, calls } = deps({ key: "sk", tokens: { amy: "t" } });
  assert.equal((await planReader("none", "amy", d)).kind, "none");
  assert.deepEqual(calls, []);
});

test("자격 — auto: API 키가 있으면 키(워크스페이스 id 함께) · 구독은 보지도 않는다", async () => {
  const { d, calls } = deps({ key: "sk-1", ws: "wrkspc_1", tokens: { amy: "t" } });
  assert.deepEqual(await planReader("auto", "amy", d), { kind: "api_key", apiKey: "sk-1", workspaceId: "wrkspc_1" });
  assert.deepEqual(calls, ["key"]);
});

test("자격 — auto: 키가 없으면 요청한 본인의 토큰으로 구독", async () => {
  const { d, calls } = deps({ tokens: { amy: "tok-amy", bob: "tok-bob" } });
  assert.deepEqual(await planReader("auto", "amy", d), { kind: "subscription", token: "tok-amy", bin: "/bin/claude" });
  assert.deepEqual(calls, ["key", "token:amy"], "다른 사람의 토큰을 봤다");
});

test("자격 — 구독이 안 되는 까닭을 말한다(실행 파일 없음 · 토큰 없음 · 요청한 사람 모름)", async () => {
  assert.match((await planReader("auto", "amy", deps({ bin: null, tokens: { amy: "t" } }).d) as { why: string }).why, /실행 파일/);
  assert.match((await planReader("auto", "amy", deps({}).d) as { why: string }).why, /토큰/);
  assert.equal((await planReader("subscription", null, deps({ tokens: { amy: "t" } }).d)).kind, "none");
});

test("자격 — subscription 이면 API 키가 있어도 구독 · api_key 면 토큰이 있어도 구독으로 안 간다", async () => {
  assert.equal((await planReader("subscription", "amy", deps({ key: "sk", tokens: { amy: "t" } }).d)).kind, "subscription");
  const p = await planReader("api_key", "amy", deps({ tokens: { amy: "t" } }).d);
  assert.equal(p.kind, "none");
  assert.match((p as { why: string }).why, /API 키/);
});

test("자격 — 금고 조회가 던지면 없음으로 본다(소환을 막지 않는다)", async () => {
  assert.equal((await planReader("auto", "amy", deps({ throwKey: true, tokens: { amy: "t" } }).d)).kind, "subscription");
});

// ── `claude -p` ──────────────────────────────────────────────────────────────
const root = fs.mkdtempSync(path.join(os.tmpdir(), "recall-reader-"));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let binNo = 0;
/** 가짜 claude — 불린 모양을 log 에 적고 mode 대로 답한다. */
function fakeClaude(mode: "ok" | "fail" | "is_error" | "hang" | "slow"): { bin: string; log: string } {
  const dir = path.join(root, `bin-${++binNo}`);
  fs.mkdirSync(dir);
  const log = path.join(dir, "call.json"), bin = path.join(dir, "claude");
  const ok = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: '[{"i":0,"p":90}]', usage: { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 1, output_tokens: 7 } });
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require("fs");
let input = "";
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd(), stdin: input }));
  const mode = ${JSON.stringify(mode)};
  if (mode === "hang") { setInterval(() => {}, 1000); return; }
  if (mode === "fail") { process.stderr.write("인증 실패\\n"); process.exit(1); }
  if (mode === "is_error") { process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: "모델 오류" })); return; }
  setTimeout(() => process.stdout.write(${JSON.stringify(ok)}), mode === "slow" ? 400 : 0);
});
`, { mode: 0o755 });
  return { bin, log };
}
const callOf = (log: string) => JSON.parse(fs.readFileSync(log, "utf8")) as { argv: string[]; env: Record<string, string>; cwd: string; stdin: string };

test("claude -p — 실험과 같은 인자 · 프롬프트는 표준입력 · 답과 사용량(캐시 포함 입력)을 읽는다", async () => {
  const { bin, log } = fakeClaude("ok");
  const r = await runClaudeCli(bin, "tok-amy", "프롬프트 본문", 10_000);
  assert.equal(r.ok, true);
  assert.equal(r.text, '[{"i":0,"p":90}]');
  assert.deepEqual(r.usage, { input_tokens: 16, output_tokens: 7 });
  const c = callOf(log);
  assert.deepEqual(c.argv, [...CLAUDE_ARGS]);
  assert.deepEqual(c.argv.slice(0, 5), ["-p", "--model", READER_MODEL, "--tools", ""], "도구를 끄지 않았다");
  assert.equal(c.stdin, "프롬프트 본문");
  assert.ok(!c.argv.some((a) => a.includes("프롬프트")), "프롬프트가 인자로 샜다");
});

test("claude -p — 환경은 허용목록만: 본인 토큰 · 새 임시 홈 · 게이트웨이 비밀과 API 키는 안 넘어간다 · 끝나면 홈을 지운다", async () => {
  const keep = { k: process.env.ANTHROPIC_API_KEY, d: process.env.ITEMS_DATABASE_URL };
  process.env.ANTHROPIC_API_KEY = "sk-parent"; process.env.ITEMS_DATABASE_URL = "postgres://secret@db/x";
  try {
    const { bin, log } = fakeClaude("ok");
    await runClaudeCli(bin, "tok-amy", "p", 10_000);
    const c = callOf(log);
    assert.equal(c.env.CLAUDE_CODE_OAUTH_TOKEN, "tok-amy");
    assert.equal(c.env.ANTHROPIC_API_KEY, undefined, "API 키가 넘어가면 구독이 아니라 그 키로 나간다");
    assert.equal(c.env.ITEMS_DATABASE_URL, undefined, "게이트웨이 비밀이 자식에 넘어갔다");
    //  홈 = 일한 폴더 = 새 임시 폴더(맥의 /var → /private/var 때문에 이름으로 견준다 — 폴더는 이미 지워졌다)
    assert.match(path.basename(c.env.HOME), /^lively-recall-/);
    assert.equal(path.basename(c.cwd), path.basename(c.env.HOME));
    assert.equal(c.env.CLAUDE_CONFIG_DIR, c.env.HOME);
    assert.equal(c.env.LIVELY_HOOKS_OFF, "1");
    assert.ok(!fs.existsSync(c.cwd), "임시 홈이 남았다");
  } finally {
    if (keep.k === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = keep.k;
    if (keep.d === undefined) delete process.env.ITEMS_DATABASE_URL; else process.env.ITEMS_DATABASE_URL = keep.d;
  }
});

test("claude -p — 실패는 던지지 않는다: 종료 코드 · is_error · 실행 파일 없음", async () => {
  const fail = await runClaudeCli(fakeClaude("fail").bin, "t", "p", 10_000);
  assert.equal(fail.ok, false);
  assert.match(String(fail.error), /종료 코드 1/);
  const isErr = await runClaudeCli(fakeClaude("is_error").bin, "t", "p", 10_000);
  assert.deepEqual([isErr.ok, isErr.error], [false, "모델 오류"]);
  const none = await runClaudeCli(path.join(root, "없는-claude"), "t", "p", 10_000);
  assert.equal(none.ok, false);
  assert.match(String(none.error), /실행 실패/);
});

test("claude -p — 띄우기가 곧바로 던져도 던지지 않고 실패 · 임시 홈을 지운다", async () => {
  const mine = () => new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("lively-recall-")));
  const before = mine();
  const throwing = (() => { throw Object.assign(new Error("spawn EACCES"), { code: "EACCES" }); }) as unknown as Parameters<typeof runClaudeCli>[4];
  const r = await runClaudeCli("/bin/claude", "tok", "p", 5_000, throwing);
  assert.equal(r.ok, false);
  assert.match(String(r.error), /실행 실패: spawn EACCES/);
  assert.deepEqual([...mine()].filter((f) => !before.has(f)), [], "임시 홈(토큰을 실은 자리)이 남았다");
});

test("claude -p — 시간 상한을 넘으면 죽이고 실패 · 임시 홈도 지운다", async () => {
  const { bin, log } = fakeClaude("hang");
  const t0 = Date.now();
  //  상한은 가짜가 뜨고 표준입력을 다 읽을 만큼은 준다(그래야 어디서 일했는지 기록이 남는다 — 부하 걸린 기계에서 node 기동이 0.5초를 넘는다).
  const r = await runClaudeCli(bin, "t", "p", 2_500);
  assert.deepEqual([r.ok, r.error], [false, "시간 초과"]);
  assert.ok(Date.now() - t0 < 8_000);
  await new Promise((res) => setTimeout(res, 100));
  assert.ok(!fs.existsSync(callOf(log).cwd));
});

test("동시 실행 상한 — 구독은 4개까지 · 넘친 요청만 실패 · 끝나면 다시 받는다", async () => {
  assert.equal(SUBSCRIPTION_CONCURRENCY, 4);
  const { bin } = fakeClaude("slow");
  const plan = { kind: "subscription" as const, token: "t", bin };
  const rs = await Promise.all(Array.from({ length: SUBSCRIPTION_CONCURRENCY + 1 }, () => runReader(plan, "p", { timeoutMs: 10_000 })));
  assert.deepEqual(rs.map((r) => r.ok).sort(), [false, true, true, true, true]);
  assert.equal(rs.find((r) => !r.ok)?.error, "동시 실행 상한");
  assert.equal((await runReader(plan, "p", { timeoutMs: 10_000 })).ok, true);
});

test("cli 결과 읽기 — 빈 글 · 깨진 글은 null · 앞 잡음은 건너뛴다 · subtype 이 success 가 아니면 오류", () => {
  assert.equal(parseCliResult(""), null);
  assert.equal(parseCliResult("not json"), null);
  assert.deepEqual(parseCliResult('경고 한 줄\n{"result":"x","usage":{"input_tokens":1,"output_tokens":2}}'), { text: "x", isError: false, usage: { input_tokens: 1, output_tokens: 2 } });
  assert.equal(parseCliResult('{"subtype":"error_max_turns","result":""}')?.isError, true);
});

// ── API 키 ───────────────────────────────────────────────────────────────────
test("API 키 — Haiku 5.5 · 프롬프트 한 덩어리 · 키와 워크스페이스 id 를 헤더로 · 오류는 ok:false", async () => {
  const seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  let next = reply(200, { content: [{ type: "text", text: '[{"i":1,"p":70}]' }], usage: { input_tokens: 30, output_tokens: 4 }, model: READER_MODEL, stop_reason: "end_turn" });
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    seen.push({ url: String(url), headers: Object.fromEntries(h.entries()), body: JSON.parse(String(init?.body ?? "{}")) });
    return next;
  }) as typeof fetch;
  const plan = { kind: "api_key" as const, apiKey: "sk-ws", workspaceId: "wrkspc_9" };
  const ok = await runReader(plan, "읽어 줘", { fetchImpl, timeoutMs: 5_000 });
  assert.deepEqual([ok.ok, ok.text, ok.usage], [true, '[{"i":1,"p":70}]', { input_tokens: 30, output_tokens: 4 }]);
  assert.equal(seen[0].body.model, READER_MODEL);
  assert.deepEqual(seen[0].body.messages, [{ role: "user", content: "읽어 줘" }]);
  assert.equal(seen[0].headers["x-api-key"], "sk-ws");
  assert.equal(seen[0].headers["anthropic-workspace-id"], "wrkspc_9");
  next = reply(429, { error: { type: "rate_limit_error", message: "slow down" } });
  const bad = await runReader(plan, "읽어 줘", { fetchImpl, timeoutMs: 5_000 });
  assert.equal(bad.ok, false);
  assert.match(String(bad.error), /rate_limit_error/);
  assert.ok(API_CONCURRENCY >= SUBSCRIPTION_CONCURRENCY);
});

// ── 즉시 넣기 문턱 설정(C 행 · 2026-12-14) ──
test("C1~C4 immediate_gap — 없으면 기본 0.025 · 0~0.2 의 숫자만 받고 경계는 그대로 · 범위 밖 · 문자열 · NaN 은 기본값", () => {
  assert.equal(parseRecallV2Config({ mode: "on" }).immediate_gap, 0.025);
  assert.equal(parseRecallV2Config({ immediate_gap: 0.03 }).immediate_gap, 0.03);
  assert.equal(parseRecallV2Config({ immediate_gap: 0 }).immediate_gap, 0);
  assert.equal(parseRecallV2Config({ immediate_gap: 0.2 }).immediate_gap, 0.2);
  for (const bad of [-0.01, 0.21, "0.03", Number.NaN, null, Infinity]) assert.equal(parseRecallV2Config({ immediate_gap: bad }).immediate_gap, 0.025, String(bad));
});

