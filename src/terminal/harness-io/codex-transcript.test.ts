// 코덱스 0.177.4 기록에서 축약한 형태. 중첩 실행의 제목과 결과를 구분한다.
import assert from "node:assert/strict";
import test from "node:test";
import { parseCodex } from "./codex.js";
import type { ChatAssistantLine, ChatUserLine } from "./chat-line.js";

const ri = (payload: unknown) => JSON.stringify({ type: "response_item", payload });
const event = (payload: unknown) => JSON.stringify({ type: "event_msg", payload });
const parse = (...rows: string[]) => parseCodex(rows.join("\n"), {}).lines;

test("시작 줄이 없는 창도 실제 작업 시간과 작업 위치, 에이전트 완료를 보존한다", () => {
  const agent = (kind: string) => event({ type: "item_completed", item: { type: "SubAgentActivity", agent_path: "/root/check", kind, message: "private" } });
  const lines = parse(JSON.stringify({ type: "turn_context", payload: { cwd: "/work" } }), agent("started"),
    ri({ type: "message", role: "assistant", content: [{ type: "output_text", text: "답" }] }),
    event({ type: "task_complete", duration_ms: 3095847 }), agent("completed"));
  assert.equal(lines.length, 3);
  assert.equal((lines[0] as ChatAssistantLine).cwd, "/work");
  assert.equal(lines[1].type === "system" && lines[1].durationMs, 3095847);
  assert.deepEqual((lines[2] as ChatAssistantLine).message.content, [{ type: "tool_activity", name: "agent_completed", detail: "/root/check" }]);
  assert.doesNotMatch(JSON.stringify(lines), /private/);
});
const result = (output: unknown) => (parse(ri({ type: "custom_tool_call_output", call_id: "a", output }))[0] as ChatUserLine).message.content[0];

test("문자열 출력과 빈 응답을 구분한다", () => {
  for (const text of ["Script running with cell ID 7\n", "결과", ""]) {
    assert.deepEqual(result(text), { type: "tool_result", tool_use_id: "a", content: text });
  }
});

test("배열에서 글과 이미지 순서를 보존하고 이미지 데이터는 제외한다", () => {
  assert.deepEqual(result([{ type: "input_text", text: "가" }, { type: "input_image", image_url: "private" }, { type: "input_text", text: "나" }]),
    { type: "tool_result", tool_use_id: "a", content: "가\n[이미지]\n나" });
});

test("사용자 도구도 실패와 암호문을 처리한다", () => {
  const cipher = "gAAAAA" + "a".repeat(25);
  assert.doesNotMatch(JSON.stringify(parse(ri({ type: "custom_tool_call", name: "exec", call_id: "a", input: "text(" + cipher + ")" }))), /gAAAAA/);
  assert.deepEqual(result({ content: "실패 " + cipher, success: false }), { type: "tool_result", tool_use_id: "a", content: "실패 (암호화된 내용)", is_error: true });
});

test("exec 내부 명령과 MCP는 완료 항목에서 제목과 상태만, 중복 메시지·도구·내부 자료는 제외한다", () => {
  const item = (it: object) => event({ type: "item_completed", item: it });
  const lines = parse(
    item({ type: "CommandExecution", id: "exec-1", command: ["/bin/zsh", "-lc", "npm run build"], exit_code: 1, aggregated_output: "private" }),
    item({ type: "McpToolCall", id: "exec-2", server: "lively", tool: "knowledge_get", status: "completed", arguments: "private", result: { content: "private" } }),
    item({ type: "McpToolCall", id: "call_3", server: "lively", tool: "knowledge_get" }),
    item({ type: "Reasoning", id: "exec-3", raw_content: ["private"] }), item({ type: "AgentMessage", content: "private" }));
  assert.equal(lines.length, 2);
  assert.doesNotMatch(JSON.stringify(lines), /private/);
  assert.deepEqual((lines[0] as ChatAssistantLine).message.content[0], { type: "tool_activity", name: "exec_command", detail: "npm run build", is_error: true });
  assert.deepEqual((lines[1] as ChatAssistantLine).message.content[0], { type: "tool_activity", name: "lively.knowledge_get" });
});

test("처음 읽은 버전·위치, 마지막 답변과 중단을 다음 창에 전달한다", () => {
  const start = parseCodex(JSON.stringify({ type: "session_meta", payload: { cli_version: "0.177.4", cwd: "/work", base_instructions: "private" } }), {});
  const { lines } = parseCodex([ri({ type: "message", phase: "final_answer", role: "assistant", content: [{ type: "output_text", text: "끝" }] }),
    event({ type: "turn_aborted" })].join("\n"), start.state);
  const msg = lines[0] as ChatAssistantLine;
  assert.equal(msg.version, "0.177.4");
  assert.equal(msg.cwd, "/work");
  assert.equal(msg.message.phase, "final_answer");
  assert.equal(lines[1].type === "system" && lines[1].subtype, "interrupted");
  assert.doesNotMatch(JSON.stringify(lines), /private/);
});

test("중간부터 읽으면 모르는 버전은 비워 두고 압축 사실만 표시한다", () => {
  const lines = parse(ri({ type: "message", role: "assistant", content: [{ type: "output_text", text: "답" }] }), event({ type: "context_compacted" }));
  assert.equal((lines[0] as ChatAssistantLine).version, undefined);
  assert.equal(lines[1]?.type === "system" && lines[1].subtype, "compact");
});
