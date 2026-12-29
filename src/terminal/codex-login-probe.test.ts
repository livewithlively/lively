// #6999 — «ChatGPT 로그인이 살아 있나» 의 판정. 오류 글은 2026-12-29 에 codex 0.180.0 에서 실제로 받은 것이다(모듈 머리말의 표).
//  이게 틀리면: 멀쩡한 로그인을 다시 하라고 한다 · 거둬진 로그인을 «로그인됨» 이라고 한다 · 코덱스의 글이나 세션의 토큰이 밖으로 나간다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexLoginProbeScript, codexLoginVerdict, readCodexLoginProbe } from "./codex-login-probe.js";

const err = (message: string) => ({ error: { code: -32603, message } });
const ok = { result: { account: { type: "chatgpt", planType: "plus" }, requiresOpenaiAuth: true } };
const limits = { result: { rateLimits: {} } };

test("P1 거둬진 로그인 — 요금제와 갱신 토큰이 있나에 따라 글이 다르지만 모두 dead 다", () => {
  const dead = [
    ["회사 · 갱신 토큰 없음", err("failed to load workspace requirements: cloud config: request failed (HTTP 401)"), err("failed to load configuration: Failed to load cloud config bundle (workspace-managed policies).")],
    ["개인 · 갱신 토큰 없음", err("workspace routing discovery unauthorized (401)"), err("failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized; content-type=text/plain")],
    ["회사 · 갱신 토큰 있음", err("failed to load workspace requirements: cloud config: authentication failed (HTTP 401)"), err("failed to load configuration: Your access token could not be refreshed. Please log out and sign in again.")],
    ["개인 · 갱신 토큰 있음", err("Your access token could not be refreshed. Please log out and sign in again."), null],
    ["앞 판 — account/read 는 파일로만 답한다", ok, err("failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized")],
  ] as const;
  for (const [name, a, l] of dead) assert.equal(codexLoginVerdict(a, l), "dead", name);
});

test("P2 네트워크가 막힌 것은 로그인 탓이 아니다 — 같은 «cloud config bundle» 글이 나와도 unknown", () => {
  assert.equal(codexLoginVerdict(err("failed to load workspace requirements: cloud config: request failed"), err("failed to load configuration: Failed to load cloud config bundle (workspace-managed policies).")), "unknown");
  assert.equal(codexLoginVerdict(err("workspace routing discovery failed"), err("failed to fetch codex rate limits: error sending request for url (https://chatgpt.com/backend-api/wham/usage)")), "unknown");
  assert.equal(codexLoginVerdict(null, null), "unknown");
  assert.equal(codexLoginVerdict(ok, null), "unknown", "계정은 파일로만 왔고 서버의 답은 못 받았다");
});

test("P3 정상 · 로그인한 적 없음 · OpenAI 로그인이 필요 없는 설정 · API 키", () => {
  assert.equal(codexLoginVerdict(ok, limits), "alive");
  assert.equal(codexLoginVerdict({ result: { account: null, requiresOpenaiAuth: true } }, null), "none");
  assert.equal(codexLoginVerdict({ result: { account: null, requiresOpenaiAuth: false } }, null), "unknown");
  assert.equal(codexLoginVerdict({ result: { account: { type: "apiKey" }, requiresOpenaiAuth: true } }, err("chatgpt authentication required to read rate limits")), "alive");
});

test("P4 출력에서 상태 한 낱말만 읽는다", () => {
  assert.equal(readCodexLoginProbe("경고\n@@login dead\n"), "dead");
  for (const bad of ["", "@@login 이상함", "dead", null, undefined]) assert.equal(readCodexLoginProbe(bad), "unknown");
});

/** 가짜 codex 를 PATH 앞에 두고 실제 셸로 돌린다. replies = [account/read 의 답, rateLimits 의 답]. */
async function run(replies: readonly unknown[] | "hang" | "crash" | "missing", timeoutMs = 4_000): Promise<{ out: string; asked: string[]; env: Record<string, string> }> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "codex-probe-"));
  try {
    const bin = path.join(dir, "bin"), home = path.join(dir, "it's home");   // 따옴표와 빈칸이 있는 홈
    await fsp.mkdir(bin); await fsp.mkdir(home);
    if (replies !== "missing") {
      await fsp.writeFile(path.join(bin, "codex"), `#!${process.execPath}
const fs = require("node:fs"), home = process.env.HOME;
fs.writeFileSync(home + "/env", JSON.stringify(process.env));
const replies = ${JSON.stringify(replies)}; let buf = "";
if (replies === "crash") process.exit(3);
process.stdin.on("data", (d) => { buf += d; for (let i; (i = buf.indexOf("\\n")) >= 0;) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); fs.appendFileSync(home + "/asked", m.method + "\\n");
  if (m.id === 1) { console.log(JSON.stringify({ method: "remoteControl/status/changed", params: {} })); console.log(JSON.stringify({ id: 1, result: {} })); }
  else if (m.id && replies !== "hang") console.log(JSON.stringify({ id: m.id, ...replies[m.id - 2] })); } });
`, { mode: 0o755 });
    }
    const node = path.dirname(process.execPath);
    const out = await new Promise<string>((resolve, reject) => execFile("/bin/sh", ["-c", codexLoginProbeScript(home, timeoutMs)],
      { env: { PATH: replies === "missing" ? "/nonexistent" : `${bin}:${node}:/usr/bin:/bin`, CODEX_ACCESS_TOKEN: "세션의 토큰", OPENAI_API_KEY: "세션의 키" }, timeout: 20_000 }, (e, so) => (e ? reject(e) : resolve(so))));
    const read = (f: string): Promise<string> => fsp.readFile(path.join(home, f), "utf8").catch(() => "");
    return { out, asked: (await read("asked")).trim().split("\n").filter(Boolean), env: JSON.parse(await read("env") || "{}") as Record<string, string> };
  } finally { await fsp.rm(dir, { recursive: true, force: true }); }
}

test("P5 실제 셸로 돌린다 — 상태 한 낱말만 나오고, 세션의 인증 환경변수는 물려주지 않는다", async () => {
  const dead = await run([err("workspace routing discovery unauthorized (401)")]);
  assert.equal(dead.out.trim(), "@@login dead", "코덱스의 글은 나오지 않는다");
  assert.deepEqual(dead.asked, ["initialize", "initialized", "account/read"], "거둬진 것을 알았으면 더 묻지 않는다");
  const alive = await run([ok, limits]);
  assert.equal(readCodexLoginProbe(alive.out), "alive");
  assert.deepEqual(alive.asked, ["initialize", "initialized", "account/read", "account/rateLimits/read"]);
  assert.ok(alive.env.CODEX_HOME?.endsWith("it's home/.codex"), "그 사람의 홈을 본다");
  for (const k of ["CODEX_ACCESS_TOKEN", "OPENAI_API_KEY"]) assert.equal(alive.env[k], undefined, `세션에 주입된 ${k} 를 물려주지 않는다`);
});

test("P6 도구가 없거나 · 곧바로 죽거나 · 답이 없으면 unknown 이고 제때 끝난다", async () => {
  for (const how of ["missing", "crash", "hang"] as const) {
    const t0 = Date.now(), r = await run(how, 1_500);
    assert.equal(r.out.trim(), "@@login unknown", how);
    assert.equal(r.asked.length > 0, how === "hang", `${how} — 가짜 codex 가 뜻대로 불렸나`);
    assert.ok(Date.now() - t0 < 9_000, `${how} — 매달리지 않는다`);
  }
});
