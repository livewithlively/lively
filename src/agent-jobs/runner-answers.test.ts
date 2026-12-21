// 부분 답과 답 나누기(#6667) — 진짜 노드 프로세스로 판 본체를 돌려 박동(draft)과 끝 보고(answers)를 본다. 가짜 하네스는 실측한 claude 2.1.353 의 줄(stream_event · tool_use · tool_result · result)을 낸다.
//  R1 긴 답이 자란다 · R2 도구 앞의 짧은 말 · R3 도구 앞의 긴 말(문턱) · R3b 문턱 바로 밑 · R4 물음이 열린 턴 · R5 열리지 않은 물음 · R6 두 턴 · R7 하위 에이전트 · R8 옛 게이트웨이 · R9 한 메시지에 글 둘 · R10 아주 긴 답.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ASK_MARKS, DRAFT_MAX, DRAFT_MIN } from "./plan.js";
import { JOB_BOOT_ENV, JOB_ID_ENV, BOOT_SOURCE, RUNNER_SOURCE } from "./runner.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-job-answers-"));
const FAKE = path.join(tmp, "fake.cjs");
//  대본(FAKE_TURNS) = 턴마다 메시지들. 메시지 = { say: [조각…], blocks?: [[조각…]…], tool?: { name, answer, error? }, sub?: 하위 에이전트의 말 }. 마지막 메시지의 마지막 글이 그 턴의 result 다.
fs.writeFileSync(FAKE, `
const fs = require("fs"), turns = JSON.parse(fs.readFileSync(process.env.FAKE_TURNS, "utf8")), gap = Number(process.env.FAKE_GAP || 30), queue = [];
let busy = false, closed = false, buf = "", n = 0, k = 0;
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n"), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), ev = (e, p) => out({ type: "stream_event", event: e, parent_tool_use_id: p || null });
const pump = async () => {
  if (busy) return; if (!queue.length) { if (closed) process.exit(0); return; }
  busy = true; const m = queue.shift(); out({ type: "user", isReplay: true, uuid: m.uuid, message: m.message });
  let last = "";
  for (const msg of turns[n++] || []) {
    if (msg.sub) { ev({ type: "message_start" }, "toolu_sub"); ev({ type: "content_block_delta", delta: { type: "text_delta", text: msg.sub } }, "toolu_sub"); await sleep(gap); continue; }
    ev({ type: "message_start" });
    for (const b of msg.blocks || [msg.say]) {
      ev({ type: "content_block_start", content_block: { type: "text", text: "" } });
      for (const x of b) { ev({ type: "content_block_delta", delta: { type: "text_delta", text: x } }); await sleep(gap); }
      last = b.join(""); out({ type: "assistant", message: { content: [{ type: "text", text: last }] } }); ev({ type: "content_block_stop" });
    }
    if (msg.tool) {
      const id = "toolu_" + ++k; ev({ type: "content_block_start", content_block: { type: "tool_use", id, name: msg.tool.name, input: {} } }); out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: msg.tool.name, input: {} }] } });
      ev({ type: "message_delta", delta: { stop_reason: "tool_use" } }); ev({ type: "message_stop" }); await sleep(gap);
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: msg.tool.error === true, content: [{ type: "text", text: JSON.stringify(msg.tool.answer, null, 2) }] }] } });
    } else { ev({ type: "message_delta", delta: { stop_reason: "end_turn" } }); ev({ type: "message_stop" }); }
  }
  out({ type: "result", subtype: "success", is_error: false, result: last, session_id: "0a1b2c3d-0000-4000-8000-000000000001" });
  busy = false; pump();
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { queue.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } pump(); });
process.stdin.on("end", () => { closed = true; pump(); });
`);

type Msg = { say?: string[]; blocks?: string[][]; tool?: { name: string; answer: unknown; error?: boolean }; sub?: string };
type Body = Record<string, any>;
interface Run { drafts: string[][]; result: { text: string; answers?: string[] } }
/** 대본대로 끝까지 돌린다. more = 몇 번째 박동의 답에 실을 다음 말(다음 턴을 연다). */
async function run(turns: Msg[][], o: { more?: (n: number, body: Body) => boolean; draft?: boolean; gap?: number } = {}): Promise<Run> {
  const script = path.join(tmp, `${Math.random().toString(36).slice(2)}.json`), ticks: Body[] = [], results: Body[] = []; fs.writeFileSync(script, JSON.stringify(turns));
  let gave = 0;
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => {
      const body = b ? JSON.parse(b) as Body : {}, json = (v: unknown): void => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.url!.endsWith("/boot")) return json({ id: 1, secret: "S", code: RUNNER_SOURCE.replace(/port: 8080/, `port: ${port}`), argv: [process.execPath, FAKE], live: true, prompt: "첫 말", mcp: null,
        ...(o.draft === false ? {} : { draft: { min: DRAFT_MIN, max: DRAFT_MAX, gapMs: 40, asks: ASK_MARKS } }),
        env: { FAKE_TURNS: script, FAKE_GAP: String(o.gap ?? 30) }, cwd: tmp, timeoutMs: 20_000, tickMs: 60, tailMax: 4000, resultMax: 200_000, stderrMax: 500 });
      if (req.url!.endsWith("/tick")) { ticks.push(body); const more = gave < turns.length - 1 && (o.more ?? (() => true))(ticks.length, body); if (more) gave++; return json({ cancel: false, ...(more ? { inputs: [{ id: gave, text: `말 ${gave}` }] } : {}) }); }
      results.push(body); json({ ok: true });
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as { port: number }).port;
  await new Promise<void>((resolve) => {
    const p = spawn(process.execPath, ["-e", BOOT_SOURCE.replace(/port:8080/, `port:${port}`)], { cwd: tmp, env: { ...process.env, [JOB_ID_ENV]: "1", [JOB_BOOT_ENV]: "B" }, stdio: "ignore" });
    const k = setTimeout(() => p.kill("SIGKILL"), 20_000); p.on("close", () => { clearTimeout(k); resolve(); });
  });
  await new Promise<void>((r) => srv.close(() => r()));
  assert.equal(results.length, 1, "끝 보고는 한 번");
  return { drafts: ticks.map((x) => (x.draft ?? []) as string[]), result: results[0]!.result };
}
/** 낱말로 된 n 자 넘는 글과 그 조각들(세 낱말씩). */
const words = (from: string, n: number): string[] => { const out: string[] = []; for (let i = 0, len = 0; len < n; i++) { const w = `${from}${i} `; out.push(w); len += w.length; } out[out.length - 1] = out.at(-1)!.trimEnd() + "."; return out; };
const seen = (r: Run): string[] => [...new Set(r.drafts.map((d) => d.join("\n\n")).filter(Boolean))];
const exactly = (n: number): string => `${"가".repeat(n - 1)}.`;
const SEARCH = { name: "mcp__lively__knowledge_search", answer: { hits: [] } }, ASK = { name: "mcp__lively__conversation_ask", answer: { asked: true, note: "물었다" } }, WAIT = { name: "mcp__lively__access_request", answer: { effect: "approval_required", approval_id: "7" } };

await t("R1 긴 답은 쓰는 동안 앞머리가 실려 자라고, 낱말 중간에서 끊기지 않는다", async () => {
  const whole = words("낱말", 420).join(""), say = whole.match(/[^]{1,7}/g)!, r = await run([[{ say }]]), s = seen(r);   // 조각은 낱말과 상관없이 온다
  assert.ok(s.length >= 3, `자란 횟수 ${s.length}`);
  for (const [i, x] of s.entries()) { assert.ok(whole.startsWith(x), "앞머리"); assert.ok(x.length === whole.length || /\s/.test(whole[x.length]!), `낱말 중간: …${x.slice(-8)}`); if (i) assert.ok(x.length > s[i - 1]!.length); }
  assert.ok(s[0]!.length >= DRAFT_MIN - 12, "문턱을 넘은 뒤부터");
  assert.deepEqual(r.result.answers, [whole]); assert.equal(r.result.text, whole);
});
await t("R2 도구를 부르기 전의 짧은 말은 박동에도 답에도 없다", async () => {
  const r = await run([[{ say: ["먼저 ", "찾아볼게요."], tool: SEARCH }, { say: words("답", 200) }]]);
  assert.ok(seen(r).every((x) => !x.includes("찾아볼게요"))); assert.equal(r.result.answers!.length, 1); assert.ok(!r.result.answers![0]!.includes("찾아볼게요"));
});
await t("R3 도구를 부르기 전의 긴 말은 이미 보였으므로 그 턴의 답 앞에 남는다 — 문턱을 딱 채운 글도", async () => {
  for (const say of [words("먼저", 200), [exactly(DRAFT_MIN)]]) {
    const before = say.join(""), after = words("답", 60).join(""), r = await run([[{ say, tool: SEARCH }, { say: [after] }]], { gap: 90 });
    assert.deepEqual(r.result.answers, [`${before}\n\n${after}`]); assert.ok(seen(r).includes(before), "도구가 도는 동안 앞 글이 보인다");
  }
});
await t("R3b 문턱보다 한 글자 짧은 말은 보이지 않고 답에도 없다(경계)", async () => {
  const r = await run([[{ say: [exactly(DRAFT_MIN - 1)], tool: SEARCH }, { say: ["답입니다."] }]], { gap: 90 });
  assert.deepEqual(seen(r), []); assert.deepEqual(r.result.answers, ["답입니다."]);
});
await t("R4 물음 · 승인이 열린 턴의 끝 글은 박동에도 답에도 없다 — 다음 턴의 답만 남는다", async () => {
  //  셋째는 확인을 먼저 받는 도구다(지우기 등) — 도구의 이름을 여기 적어 두지 않아도 알아본다.
  for (const tool of [ASK, WAIT, { name: "mcp__lively__some_new_delete", answer: { code: "confirm_first", effect: "approval_required", approval_id: "8" } }]) {
    const r = await run([[{ say: ["여쭐게요."], tool }, { say: words("기다립니다", 260) }], [{ say: ["거절되어 여기까지입니다."] }]], { more: (_n, b) => (b.steps ?? []).length > 0 });
    assert.ok(seen(r).every((x) => !x.includes("기다립니다")), tool.name); assert.deepEqual(r.result.answers, ["거절되어 여기까지입니다."], tool.name);
  }
});
await t("R5 물음 도구를 불렀지만 열리지 않았으면(이미 허용 · 거절 · 오류) 그 턴의 글은 답이다", async () => {
  for (const tool of [{ name: WAIT.name, answer: { effect: "allow" } }, { name: WAIT.name, answer: { effect: "deny", note: "approval_required 아님" } }, { name: ASK.name, answer: { asked: true }, error: true }, { name: "mcp__lively__knowledge_get", answer: { body_md: "문서에 approval_required 라고 적혀 있다" } }, { name: "Bash", answer: { code: "confirm_first" } }]) {
    const r = await run([[{ say: ["볼게요."], tool }, { say: ["그대로 답합니다."] }]]);
    assert.deepEqual(r.result.answers, ["그대로 답합니다."], JSON.stringify(tool));
  }
});
await t("R6 턴이 둘이면 답도 둘이고, 둘째 턴이 도는 동안 첫 답 전체가 실려 있다", async () => {
  const one = words("첫답", 200).join(""), two = words("둘째", 260), r = await run([[{ say: [one] }], [{ say: two }]], { more: (_n, b) => (b.draft ?? []).length > 0 || (b.events ?? 0) > 2 });
  assert.deepEqual(r.result.answers, [one, two.join("")]); assert.equal(r.result.text, `${one}\n\n${two.join("")}`);
  assert.ok(r.drafts.some((d) => d.length === 2 && d[0] === one && two.join("").startsWith(d[1]!)), "둘째 답이 자라는 동안 첫 답이 그대로 앞에 있다");
});
await t("R7 하위 에이전트의 글은 싣지 않는다", async () => {
  const r = await run([[{ sub: "하위 ".repeat(120) }, { say: ["본문입니다."] }]], { gap: 90 });
  assert.deepEqual(seen(r), []); assert.deepEqual(r.result.answers, ["본문입니다."]);
});
await t("R8 부분 답을 모르는 게이트웨이면 박동에 싣지 않고, 끝 글은 종전과 같다", async () => {
  const say = words("답", 300), r = await run([[{ say: ["여쭐게요."], tool: ASK }, { say }]], { draft: false });
  assert.deepEqual(seen(r), []); assert.equal(r.result.text, say.join(""));
});
await t("R9 한 메시지에 글이 둘이면 마지막 글이 답이고, 이미 보인 앞 글은 앞에 남는다", async () => {
  const long = words("앞글", 200).join(""), a = await run([[{ blocks: [[long], ["끝 글입니다."]] }]], { gap: 90 }), b = await run([[{ blocks: [["짧은 앞글."], ["끝 글입니다."]] }]]);
  assert.deepEqual(a.result.answers, [`${long}\n\n끝 글입니다.`]); assert.deepEqual(b.result.answers, ["끝 글입니다."]);
});
await t("R10 답이 아주 길어지면 부분 답을 멈춘다 — 끝 답은 그대로다", async () => {
  const say = [words("긴", DRAFT_MAX - 2000).join(""), " ", words("더", 6000).join("")], r = await run([[{ say }]], { gap: 200 });
  assert.ok(seen(r).length >= 1); assert.ok(seen(r).every((x) => x.length <= DRAFT_MAX)); assert.equal(r.drafts.at(-1)!.length, 0); assert.equal(r.result.text.length, say.join("").length);
});
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`# ${pass} pass`);
