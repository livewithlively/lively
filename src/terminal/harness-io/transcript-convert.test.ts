// 대화 기록 변환(#6520) — 새 AI 가 이전 대화를 잃지 않나 · 두 API 가 받는 모양인가.
import { strict as assert } from "node:assert";
import test from "node:test";
import { harnessIo } from "./adapter.js";
import { NO_RESULT, collectItems, convertItems, estimateTokens, fitItems, pairItems, type ConvertItem } from "./transcript-convert.js";

const T = (n: number): string => new Date(Date.UTC(2026, 11, 24, 1, 0, n)).toISOString();
const jl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const itemsOf = (h: string, text: string): ConvertItem[] => collectItems(harnessIo(h)!.parse!(text, {}).lines);
const opts = (to: string) => ({ to, fromLabel: "가", toLabel: "나", cwd: "/w", sourceFile: "/home/a/원본.jsonl", now: new Date(T(59)) });
const shape = (items: ConvertItem[]): string[] => items.map((x) => (x.k === "call" ? `call ${x.name} ${JSON.stringify(x.input)}` : `${x.k} ${x.text}`));

const CODEX = jl([
  { timestamp: T(0), type: "session_meta", payload: { id: "x", cwd: "/w" } },
  { timestamp: T(1), type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "하네스 지침" }] } },
  { timestamp: T(2), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "창고를 정리해줘" }] } },
  { timestamp: T(3), type: "response_item", payload: { type: "reasoning", encrypted_content: "암호문" } },
  { timestamp: T(4), type: "response_item", payload: { type: "function_call", call_id: "call_1", name: "shell", arguments: "{\"cmd\":\"cat a.txt\"}" } },
  { timestamp: T(5), type: "response_item", payload: { type: "function_call_output", call_id: "call_1", output: "재고 412개" } },
  { timestamp: T(6), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "읽었습니다" }] } },
]);
const CLAUDE = jl([
  { type: "user", timestamp: T(0), isMeta: true, message: { role: "user", content: "주입된 글" } },
  { type: "user", timestamp: T(1), message: { role: "user", content: "창고를 정리해줘<system-reminder>훅 글</system-reminder>" } },
  { type: "assistant", timestamp: T(2), message: { role: "assistant", content: [{ type: "thinking", thinking: "생각" }, { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "/w/a.txt" } }] } },
  { type: "user", timestamp: T(3), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "재고 412개" }] }] } },
  { type: "assistant", timestamp: T(4), isSidechain: true, message: { role: "assistant", content: [{ type: "text", text: "곁가지" }] } },
  { type: "attachment", timestamp: T(5), attachment: { type: "queued_command", prompt: "표로 써줘", commandMode: "prompt" } },
  { type: "user", timestamp: T(6), message: { role: "user", content: "<command-name>/model</command-name>" } },
  { type: "assistant", timestamp: T(7), message: { role: "assistant", content: [{ type: "text", text: "읽었습니다" }] } },
  { type: "assistant", timestamp: T(8), isApiErrorMessage: true, message: { role: "assistant", content: [{ type: "text", text: "You've hit your session limit" }] } },
]);

test("V1 ★codex → claude — 말 · 도구 입력 · 도구 결과가 그대로 가고, 지침과 암호문은 안 간다", () => {
  const out = convertItems(itemsOf("codex", CODEX), opts("claude"))!;
  const lines = out.body.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(shape(itemsOf("claude", out.body)), ["user 창고를 정리해줘", 'call shell {"cmd":"cat a.txt"}', "result 재고 412개", "ai 읽었습니다"]);
  assert.doesNotMatch(out.body, /하네스 지침|암호문/);
  //  --resume 은 마지막 줄에서 parentUuid 로 거슬러 간다 — 사슬이 끊기면 그 앞이 통째로 사라진다.
  lines.forEach((l, i) => assert.equal(l.parentUuid, i ? lines[i - 1].uuid : null, `🔴 ${i}번째 줄에서 사슬이 끊겼다`));
  assert.ok(lines.every((l) => l.sessionId === out.convId && l.cwd === "/w"));
});

test("V2 ★claude → codex — 일하는 중에 친 말까지 가고, 주입 · 곁가지 · 생각 · 명령 줄 · 한도 오류는 안 간다", () => {
  const out = convertItems(itemsOf("claude", CLAUDE), opts("codex"))!;
  assert.deepEqual(shape(itemsOf("codex", out.body)), ["user 창고를 정리해줘", 'call Read {"file_path":"/w/a.txt"}', "result 재고 412개", "user 표로 써줘", "ai 읽었습니다"]);
  assert.doesNotMatch(out.body, /주입된 글|훅 글|곁가지|생각|\/model|session limit/);
  const meta = JSON.parse(out.body.split("\n")[0]);
  assert.equal(meta.type, "session_meta");
  assert.equal(meta.payload.id, out.convId);
  assert.equal(meta.payload.cwd, "/w", "🔴 작업 폴더가 다르면 codex 가 어느 폴더로 열지 묻는다");
});

test("V3 ★다녀와도 대화가 같다 — claude → codex → claude", () => {
  const once = convertItems(itemsOf("claude", CLAUDE), opts("codex"))!;
  const back = convertItems(itemsOf("codex", once.body), opts("claude"))!;
  assert.deepEqual(shape(itemsOf("claude", back.body)), shape(itemsOf("claude", CLAUDE)));
});

test("V4 ★일하다 죽은 세션 — 결과 없는 호출에 «없다» 를 붙이고 안내에도 적는다", () => {
  const cut = CODEX.trim().split("\n").slice(0, 5).join("\n") + "\n";
  const out = convertItems(itemsOf("codex", cut), opts("claude"))!;
  assert.equal(out.openCalls, 1);
  assert.equal(out.unanswered, true);
  assert.ok(out.body.includes(NO_RESULT));
  assert.match(out.body, /결과가 기록되기 전에 멈췄습니다/);
  assert.match(out.body, /아직 답하지 않았습니다/);
});

test("V5 겹쳐 돈 호출 — 결과가 섞여 와도 제 호출 바로 뒤에 서고, 같은 번호는 한 번만", () => {
  const c = (id: string): ConvertItem => ({ k: "call", ts: T(1), id, name: "t", input: {} });
  const r = (id: string): ConvertItem => ({ k: "result", ts: T(2), id, text: id, error: false });
  const out = pairItems([c("a"), c("b"), r("b"), r("a"), c("a"), r("고아")]);
  assert.deepEqual(out.items.map((x) => `${x.k}:${(x as { id: string }).id}`), ["call:a", "result:a", "call:b", "result:b"]);
  assert.equal(out.openCalls, 0);
});

test("V6 도구 이름과 번호 — 두 API 가 받는 글자만 남고 호출과 결과의 번호가 같다", () => {
  const raw: ConvertItem[] = [
    { k: "user", ts: T(0), text: "해줘" },
    { k: "call", ts: T(1), id: "a.b", name: "server.tool 이름", input: "글자 입력" }, { k: "result", ts: T(1), id: "a.b", text: "", error: true },
    { k: "call", ts: T(2), id: "a:b", name: "x", input: {} }, { k: "result", ts: T(2), id: "a:b", text: "ok", error: false },
  ];
  const blocks = convertItems(raw, opts("claude"))!.body.trim().split("\n").flatMap((l) => { const c = JSON.parse(l).message.content; return Array.isArray(c) ? c : []; });
  const uses = blocks.filter((b) => b.type === "tool_use"), results = blocks.filter((b) => b.type === "tool_result");
  assert.ok(uses.every((u) => /^[A-Za-z0-9_-]{1,64}$/.test(u.name) && /^[A-Za-z0-9_-]+$/.test(u.id)));
  assert.notEqual(uses[0].id, uses[1].id, "🔴 다른 호출이 같은 번호가 됐다");
  assert.deepEqual(results.map((r) => r.tool_use_id), uses.map((u) => u.id));
  assert.deepEqual(uses[0].input, { input: "글자 입력" }, "claude 의 도구 입력은 객체여야 한다");
  assert.equal(results[0].is_error, true);
});

test("V7 ★긴 대화 — 예산 안에 들고, 사람 말은 다 남고, 호출과 결과는 짝으로만 빠진다", () => {
  const raw: ConvertItem[] = [];
  for (let i = 0; i < 400; i++) {
    raw.push({ k: "user", ts: T(0), text: `지시 ${i}` }, { k: "call", ts: T(0), id: `c${i}`, name: "Bash", input: { command: "x".repeat(900) } },
      { k: "result", ts: T(0), id: `c${i}`, text: "가".repeat(3000), error: false }, { k: "ai", ts: T(0), text: `답 ${i}` });
  }
  const { items, report } = fitItems(raw, 40_000);
  assert.ok(report.tokens <= 40_000, `🔴 예산을 넘었다(${report.tokens})`);
  assert.equal(items.filter((x) => x.k === "user").length, 400, "🔴 사람 말이 빠졌다");
  const calls = items.filter((x) => x.k === "call").map((x) => x.id), results = items.filter((x) => x.k === "result").map((x) => x.id);
  assert.deepEqual(calls, results, "🔴 호출과 결과의 짝이 깨졌다");
  assert.ok(report.toolsDropped > 0);
  const last = items.filter((x) => x.k === "result").at(-1) as { text: string };
  assert.equal(last.text.length, 3000, "🔴 최근 결과가 옛것보다 먼저 줄었다");
  const body = convertItems(raw, { ...opts("claude"), budget: 40_000 })!.body;
  assert.match(body, /오래된 도구 \d+건을 뺐습니다/);
  assert.ok(body.includes("/home/a/원본.jsonl"), "🔴 줄인 내용을 어디서 찾는지 말하지 않는다");
});

test("V8 짧은 대화는 한 글자도 안 줄인다 · 옮길 말이 없으면 null", () => {
  const raw = itemsOf("claude", CLAUDE);
  assert.deepEqual(fitItems(raw).items, raw);
  assert.equal(convertItems([], opts("claude")), null);
  assert.equal(convertItems(itemsOf("claude", jl([{ type: "user", isMeta: true, message: { content: "주입" } }])), opts("codex")), null);
});

test("V9 앞이 잘려 AI 말로 시작하면 claude 기록은 사람 줄로 연다 · 자른 자리에 반쪽 글자가 없다", () => {
  const out = convertItems([{ k: "ai", ts: T(1), text: "답" }], opts("claude"))!;
  assert.equal(JSON.parse(out.body.split("\n")[0]).type, "user");
  const emoji = convertItems([{ k: "user", ts: T(1), text: "a" + "😀".repeat(40_000) }], opts("claude"))!;
  assert.doesNotMatch(emoji.body, /\\ud[89a-f][0-9a-f]{2}/i, "🔴 반쪽 글자가 남았다(JSON 은 짝 잃은 반쪽만 \\ud… 로 적는다)");
  assert.ok(estimateTokens("한글") >= 2 && estimateTokens("abcdefg") <= 3);
});
