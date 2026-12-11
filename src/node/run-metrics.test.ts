// #6111 증류 실행 기록 — 진행 스트림에서 토큰 · 비용 · 왕복 · 도구 호출을 잰다(run-metrics.ts).
//  입력 모양은 실측에서 왔다: claude 는 로컬 위탁 스트림 12건(result.usage = 메시지별 합 · 메시지별 출력 토큰은 스트리밍 도중 값),
//  codex 는 `codex exec --json`(0.172.0) 한 판을 실제로 돌려 받은 줄(2026-12-11). 행 번호(C·X·S)는 사양 엣지 표의 행이다.
import test from "node:test";
import assert from "node:assert/strict";
import { streamRunMetrics, tryRunMetrics, sanitizeRunMetrics, TOOL_NAMES_MAX, OTHER_TOOLS } from "./run-metrics.js";

const j = (o: unknown): string => JSON.stringify(o);
const assistant = (id: string, content: unknown[], usage: Record<string, number>): string =>
  j({ type: "assistant", message: { id, type: "message", role: "assistant", model: "claude-sonnet-5-5", content, usage }, parent_tool_use_id: null });
const toolResult = (id: string, content: unknown, isError = false): string =>
  j({ type: "user", message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content, ...(isError ? { is_error: true } : {}) }] } });

const ERR_TEXT = "Error: 400 derived_from 이 필요합니다";
const OK_CONTENT = [{ type: "text", text: "{\"knowledge\":{\"name\":\"a\",\"version\":1}}" }];
// 한 응답이 여러 줄로 쪼개져 온다(같은 message.id) — 왕복 수는 id 로 센다.
const claudeStream = [
  j({ type: "system", subtype: "init", model: "claude-sonnet-5-5", claude_code_version: "2.1.345", tools: ["Bash", "Read", "mcp__lively__knowledge_save"] }),
  assistant("msg_A", [{ type: "thinking", thinking: "…" }], { input_tokens: 2, cache_creation_input_tokens: 30000, cache_read_input_tokens: 40000, output_tokens: 1 }),
  assistant("msg_A", [{ type: "tool_use", id: "tu1", name: "mcp__lively__knowledge_similar", input: { q: "x" } }], { input_tokens: 2, cache_creation_input_tokens: 30000, cache_read_input_tokens: 40000, output_tokens: 4 }),
  toolResult("tu1", [{ type: "text", text: "비슷한 지식 2건" }]),
  assistant("msg_B", [{ type: "tool_use", id: "tu2", name: "mcp__lively__knowledge_save", input: { name: "a" } }], { input_tokens: 1, cache_creation_input_tokens: 500, cache_read_input_tokens: 70000, output_tokens: 3 }),
  toolResult("tu2", ERR_TEXT, true),
  assistant("msg_C", [{ type: "tool_use", id: "tu3", name: "mcp__lively__knowledge_save", input: { name: "a" } }], { input_tokens: 1, cache_creation_input_tokens: 400, cache_read_input_tokens: 70500, output_tokens: 2 }),
  toolResult("tu3", OK_CONTENT),
  assistant("msg_D", [{ type: "text", text: "증류 1 · skip 0" }], { input_tokens: 1, cache_creation_input_tokens: 300, cache_read_input_tokens: 71000, output_tokens: 5 }),
  j({ type: "result", subtype: "success", is_error: false, duration_ms: 31000, duration_api_ms: 27000, num_turns: 7, result: "증류 1 · skip 0",
    total_cost_usd: 0.4123, usage: { input_tokens: 6, cache_creation_input_tokens: 31200, cache_read_input_tokens: 251500, output_tokens: 1820 },
    modelUsage: {
      "claude-haiku-5-5": { inputTokens: 1, outputTokens: 30, costUSD: 0.001, thinkingTokens: 0 },
      "claude-sonnet-5-5": { inputTokens: 5, outputTokens: 1790, costUSD: 0.4113, thinkingTokens: 210 },
    },
    permission_denials: [{ tool_name: "Write" }] }),
].join("\n") + "\n";

test("C1 · C6 · C7 — 합계는 result 줄이 정본 · 대표 모델 · 생각 토큰 · 거절 수", () => {
  const m = streamRunMetrics(claudeStream, "claude");
  assert.ok(m);
  assert.equal(m.totals_from, "result");
  assert.deepEqual(
    [m.input_tokens, m.output_tokens, m.cache_creation_tokens, m.cache_read_tokens],
    [6, 1820, 31200, 251500], "토큰 네 종류는 result.usage 그대로(메시지별 출력 1·3·2·5 를 더하면 모자란다)");
  assert.equal(m.cost_usd, 0.4123);
  assert.equal(m.duration_ms, 31000);
  assert.equal(m.api_ms, 27000);
  assert.equal(m.turns, 7);
  assert.equal(m.model, "claude-sonnet-5-5", "C6 값이 가장 큰 모델");
  assert.equal(m.thinking_tokens, 210, "C6 모델별 생각 토큰의 합");
  assert.equal(m.denied, 1, "C7");
  assert.equal(m.harness, "claude");
});

test("C15 — 시작 줄의 하네스 판 · 받은 도구 수(기본 · MCP)를 남긴다 — 도구를 좁힌 변경이 먹혔는지 본다", () => {
  const m = streamRunMetrics(claudeStream, "claude")!;
  assert.equal(m.harness_version, "2.1.345");
  assert.deepEqual(m.tools_offered, { builtin: 2, mcp: 1 });
  const noInit = streamRunMetrics(claudeStream.split("\n").filter((l) => !l.includes('"subtype":"init"')).join("\n"), "claude")!;
  assert.equal("tools_offered" in noInit, false, "시작 줄이 없으면 칸이 없다(0 이 아니다)");
  assert.equal("harness_version" in noInit, false);
});

test("C2 — 왕복 수는 서로 다른 메시지 id 수(줄 수도 num_turns 도 아니다)", () => {
  const m = streamRunMetrics(claudeStream, "claude")!;
  assert.equal(m.api_calls, 4, "msg_A 는 두 줄로 왔지만 한 번");
  assert.notEqual(m.api_calls, m.turns);
});

test("C3 · C4 — 도구는 이름별 호출 · 오류 · 결과 글자 수", () => {
  const m = streamRunMetrics(claudeStream, "claude")!;
  assert.equal(m.tool_calls, 3);
  assert.equal(m.tool_errors, 1);
  assert.deepEqual(m.tools["mcp__lively__knowledge_save"], { calls: 2, errors: 1, result_chars: ERR_TEXT.length + j(OK_CONTENT).length });
  assert.deepEqual(m.tools["mcp__lively__knowledge_similar"], { calls: 1, errors: 0, result_chars: j([{ type: "text", text: "비슷한 지식 2건" }]).length });
});

test("C5 — result 줄이 없는 판은 메시지 id 별 마지막 값을 더하고 출처를 messages 로 표시한다", () => {
  const cut = claudeStream.split("\n").filter((l) => !l.includes('"type":"result"')).join("\n");
  const m = streamRunMetrics(cut, "claude");
  assert.ok(m);
  assert.equal(m.totals_from, "messages");
  assert.equal(m.input_tokens, 2 + 1 + 1 + 1, "msg_A 는 마지막 줄 값 한 번만");
  assert.equal(m.cache_read_tokens, 40000 + 70000 + 70500 + 71000);
  assert.equal(m.output_tokens, 4 + 3 + 2 + 5, "같은 id 는 마지막 줄 값(4) · 출력은 모자랄 수 있다 — 그래서 출처로 알린다");
  assert.equal(m.cost_usd, null);
  assert.equal(m.api_calls, 4);
  assert.equal(m.model, "claude-sonnet-5-5", "init 줄의 모델");
  assert.equal("denied" in m, false, "C7 거절이 없으면 칸이 없다");
});

test("C8 — 쓰레기 줄 · 부분 끝 줄 · 남의 줄(샌드박스 끝 줄)은 건너뛴다", () => {
  const noisy = "garbage\n" + claudeStream
    + j({ type: "lvly_task_end", nonce: "e".repeat(32), exit_code: "exited", exit_status: "0", result: "success" }) + "\n{\"type\":\"assis";
  assert.deepEqual(streamRunMetrics(noisy, "claude"), streamRunMetrics(claudeStream, "claude"));
});

test("C9 · C10 — 알아볼 줄이 없으면 null(«0» 과 «못 쟀다» 를 가른다) · 무엇이 와도 던지지 않는다", () => {
  assert.equal(streamRunMetrics("", "claude"), null);
  assert.equal(streamRunMetrics("not json\n{\"x\":1}\n", "claude"), null);
  assert.equal(streamRunMetrics(j({ type: "thread.started" }), "claude"), null, "codex 줄을 claude 규칙으로 읽으면 아무것도 모른다");
  assert.equal(tryRunMetrics(undefined as unknown as string, "claude"), null);
  assert.equal(tryRunMetrics({ toString() { throw new Error("x"); } } as unknown as string, "claude"), null);
});

const toolLines = (n: number): string => Array.from({ length: n }, (_, i) =>
  assistant(`m${i}`, [{ type: "tool_use", id: `t${i}`, name: `tool_${i}`, input: {} }], { input_tokens: 1, output_tokens: 1 })).join("\n");

test("C11 — 이름이 상한을 넘으면 넘친 이름은 한 칸에 모으고 합은 그대로", () => {
  const m = streamRunMetrics(toolLines(TOOL_NAMES_MAX + 6), "claude")!;
  assert.equal(Object.keys(m.tools).length, TOOL_NAMES_MAX + 1);
  assert.equal(m.tools[OTHER_TOOLS]?.calls, 6);
  assert.equal(m.tool_calls, TOOL_NAMES_MAX + 6);
});

test("C12 — 이름이 정확히 상한이면 넘침 칸이 없다(경계)", () => {
  const m = streamRunMetrics(toolLines(TOOL_NAMES_MAX), "claude")!;
  assert.equal(Object.keys(m.tools).length, TOOL_NAMES_MAX);
  assert.equal(Object.hasOwn(m.tools, OTHER_TOOLS), false);
});

test("C13 — 도구 이름이 __proto__ 여도 평범한 칸이다", () => {
  const m = streamRunMetrics(assistant("m1", [{ type: "tool_use", id: "t1", name: "__proto__", input: {} }], { input_tokens: 1, output_tokens: 1 }), "claude")!;
  assert.equal(Object.getPrototypeOf(m.tools), Object.prototype);
  assert.ok(Object.hasOwn(m.tools, "__proto__"));
  assert.equal(JSON.parse(JSON.stringify(m)).tools.__proto__.calls, 1, "DB 에 적히는 꼴(JSON)에도 남는다");
});

test("C14 — 결과가 안 온 호출(중간에 끊김)은 호출로 세되 오류가 아니다", () => {
  const m = streamRunMetrics(assistant("m1", [{ type: "tool_use", id: "t1", name: "Bash", input: {} }], { input_tokens: 1, output_tokens: 1 }), "claude")!;
  assert.deepEqual(m.tools.Bash, { calls: 1, errors: 0, result_chars: 0 });
  assert.equal(m.tool_errors, 0);
});

// codex exec --json(0.172.0) 실제 한 판 — 결과 본문만 줄이고 실패한 호출 둘을 더했다.
const codexStream = [
  j({ type: "thread.started", thread_id: "01a264ba-63a2-7ff2-b313-fc4382f80365" }),
  j({ type: "item.completed", item: { id: "item_0", type: "error", message: "Combined user instructions use 36614 bytes" } }),
  j({ type: "turn.started" }),
  j({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: "요청하신 명령을 먼저 실행하겠습니다." } }),
  j({ type: "item.started", item: { id: "item_2", type: "command_execution", command: "/bin/zsh -lc 'echo hi'", aggregated_output: "", exit_code: null, status: "in_progress" } }),
  j({ type: "item.completed", item: { id: "item_2", type: "command_execution", command: "/bin/zsh -lc 'echo hi'", aggregated_output: "hi\n", exit_code: 0, status: "completed" } }),
  j({ type: "item.started", item: { id: "item_3", type: "mcp_tool_call", server: "lively", tool: "whoami", arguments: {}, result: null, error: null, status: "in_progress" } }),
  j({ type: "item.completed", item: { id: "item_3", type: "mcp_tool_call", server: "lively", tool: "whoami", arguments: {}, result: { content: [{ type: "text", text: "{}" }] }, error: null, status: "completed" } }),
  j({ type: "item.completed", item: { id: "item_4", type: "mcp_tool_call", server: "lively", tool: "session_rename", arguments: { name: "x" }, result: null, error: { message: "denied" }, status: "failed" } }),
  j({ type: "item.completed", item: { id: "item_5", type: "command_execution", command: "false", aggregated_output: "", exit_code: 1, status: "completed" } }),
  j({ type: "item.completed", item: { id: "item_6", type: "agent_message", text: "ok" } }),
  j({ type: "turn.completed", usage: { input_tokens: 121878, cached_input_tokens: 80640, cache_write_input_tokens: 0, output_tokens: 134, reasoning_output_tokens: 12 } }),
].join("\n") + "\n";

test("X1 — codex 턴 끝 usage: 입력은 캐시분을 뺀 값 · 생각 = reasoning · 비용과 왕복 수는 모른다", () => {
  const m = streamRunMetrics(codexStream, "codex")!;
  assert.equal(m.totals_from, "turns");
  assert.equal(m.input_tokens, 121878 - 80640, "codex 의 input_tokens 는 캐시분을 포함한 총량");
  assert.equal(m.cache_read_tokens, 80640);
  assert.equal(m.cache_creation_tokens, 0);
  assert.equal(m.output_tokens, 134);
  assert.equal(m.thinking_tokens, 12);
  assert.equal(m.turns, 1);
  assert.equal(m.api_calls, null, "codex 스트림엔 왕복 수가 없다 — 지어내지 않는다");
  assert.equal(m.cost_usd, null);
});

test("X2 — codex 턴 둘은 더한다", () => {
  const two = codexStream + j({ type: "turn.started" }) + "\n"
    + j({ type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 400, cache_write_input_tokens: 100, output_tokens: 50, reasoning_output_tokens: 0 } }) + "\n";
  const m = streamRunMetrics(two, "codex")!;
  assert.equal(m.turns, 2);
  assert.equal(m.input_tokens, (121878 - 80640) + (1000 - 400 - 100));
  assert.equal(m.cache_read_tokens, 80640 + 400);
  assert.equal(m.cache_creation_tokens, 100);
  assert.equal(m.output_tokens, 184);
});

test("X3 · X4 · X5 — 완료된 것만 한 번 · 실패한 MCP · exit 1 명령은 오류", () => {
  const m = streamRunMetrics(codexStream, "codex")!;
  assert.equal(m.tool_calls, 4, "item.started 는 세지 않는다");
  assert.equal(m.tool_errors, 2);
  assert.deepEqual(Object.keys(m.tools).sort(), ["mcp__lively__session_rename", "mcp__lively__whoami", "shell"]);
  assert.deepEqual(m.tools.shell, { calls: 2, errors: 1, result_chars: 3 });
  assert.equal(m.tools["mcp__lively__session_rename"]?.errors, 1);
  assert.equal(m.tools["mcp__lively__whoami"]?.errors, 0);
});

test("X6 · X7 — usage 가 없으면 토큰 칸은 null(도구 수는 남는다) · 캐시가 총량보다 크면 입력은 0", () => {
  const noUsage = codexStream.split("\n").filter((l) => !l.includes("turn.completed")).join("\n");
  const a = streamRunMetrics(noUsage, "codex")!;
  assert.equal(a.totals_from, null);
  assert.equal(a.input_tokens, null);
  assert.equal(a.output_tokens, null);
  assert.equal(a.tool_calls, 4);
  const odd = streamRunMetrics(j({ type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 50, output_tokens: 1 } }), "codex")!;
  assert.equal(odd.input_tokens, 0);
});

test("S1~S6 — sanitize: 알려진 칸만 · 0 이상의 유한수만 · 길이와 칸 수 상한 안에서 다시 만든다", () => {
  assert.equal(sanitizeRunMetrics(null), null, "S1");
  assert.equal(sanitizeRunMetrics("x"), null, "S1");
  assert.equal(sanitizeRunMetrics({ v: 2 }), null, "S1 모르는 판형은 받지 않는다");
  const m = sanitizeRunMetrics({
    v: 1, harness: "claude", totals_from: "result", model: "m".repeat(500), input_tokens: -5, output_tokens: 12.6, cost_usd: Infinity,
    cache_creation_tokens: "9", tool_calls: 3, tool_errors: 1, extra: "버린다", denied: 0,
    tools: { a: { calls: 2, errors: 1, result_chars: 10, junk: 1 }, b: "x" },
  });
  assert.ok(m);
  assert.equal(m.input_tokens, null, "S2 음수");
  assert.equal(m.output_tokens, 13);
  assert.equal(m.cost_usd, null, "S2 유한수가 아님");
  assert.equal(m.cache_creation_tokens, null, "S2 문자열 수");
  assert.equal("extra" in m, false, "S3");
  assert.deepEqual(m.tools, { a: { calls: 2, errors: 1, result_chars: 10 } }, "S3 도구 칸도 알려진 칸만");
  assert.equal(m.model?.length, 80, "S4");
  const many: Record<string, unknown> = {};
  for (let i = 0; i < 500; i++) many[`t${i}`] = { calls: 1, errors: 0, result_chars: 0 };
  assert.equal(Object.keys(sanitizeRunMetrics({ v: 1, harness: "claude", tools: many })!.tools).length, TOOL_NAMES_MAX + 1, "S5");
  assert.equal("denied" in m, false, "S6 0 이면 칸을 두지 않는다");
  const o = sanitizeRunMetrics({ v: 1, harness: "claude", tools_offered: { builtin: 3, mcp: -1 }, harness_version: "v".repeat(99) })!;
  assert.equal("tools_offered" in o, false, "S2 음수가 섞인 도구 수는 칸째 버린다");
  assert.equal(o.harness_version?.length, 40, "S4 판 이름 길이 상한");
});

test("S7 — 우리가 만든 값은 JSON 왕복 뒤에도 그대로 통과한다", () => {
  for (const [s, h] of [[claudeStream, "claude"], [codexStream, "codex"]] as const) {
    const made = streamRunMetrics(s, h);
    assert.deepEqual(sanitizeRunMetrics(JSON.parse(JSON.stringify(made))), made);
  }
});
