// 하네스 표(#1710 · #6830) — 위탁이 하네스를 무엇으로 띄우고, 진행 기록에서 무엇을 답으로 읽는가.
//  이 인자로 진짜 프로세스를 띄워 지시가 닿는지는 agent-jobs/work-runner.test 가, 중앙 샌드박스의 글은 sandbox-task.test 가 본다.
//  이게 틀리면: 하네스가 승인을 기다리며 시간 상한까지 매달리거나, 지시 없이 돌거나, 다 한 일의 요약이 빈 글로 남는다.
import { strict as assert } from "node:assert";
import test from "node:test";
import { ARGV_PROMPT_MAX, HEADLESS, extractResult } from "./headless.js";

const AT = "/w/prompt.txt", TEXT = "첫 줄 'a' \"b\" $HOME `id` \\ * ?\n둘째 줄\t끝  \n\n";
/** 하네스 → [인자 없이, 인자 둘과 함께, 표준 입력으로 받나]. 표에 하네스를 더하면 여기도 채운다. */
const WANT: Record<string, [string[], string[], boolean]> = {
  claude: [["-p", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"],
    ["-p", "--model", "m", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"], true],
  codex: [["exec", "--json", "--dangerously-bypass-approvals-and-sandbox"],
    ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "--model", "m"], true],
  //  지시가 인자로 간다. 끝의 줄바꿈만 떼고 따옴표 · $ · 줄바꿈은 글자 그대로다.
  antigravity: [["--print", TEXT.replace(/\n+$/, ""), "--output-format", "stream-json", "--dangerously-skip-permissions"],
    ["--print", TEXT.replace(/\n+$/, ""), "--model", "m", "--output-format", "stream-json", "--dangerously-skip-permissions"], false],
  grok: [["--prompt-file", AT, "--output-format", "streaming-messages-json", "--always-approve"],
    ["--prompt-file", AT, "--model", "m", "--output-format", "streaming-messages-json", "--always-approve"], false],
  cursor: [["-p", "--output-format", "stream-json", "--trust", "--force"],
    ["-p", "--output-format", "stream-json", "--trust", "--force", "--model", "m"], true],
};
test("H1 ★ 하네스마다 띄우는 인자 — 승인을 우회하는 플래그가 늘 있다", () => {
  assert.deepEqual(Object.keys(HEADLESS).sort(), Object.keys(WANT).sort());
  for (const [key, [bare, flagged, stdin]] of Object.entries(WANT)) {
    const spec = HEADLESS[key]!;
    assert.deepEqual(spec.argv([], AT, TEXT), bare, key);
    assert.deepEqual(spec.argv(["--model", "m"], AT, TEXT), flagged, key);
    assert.equal(spec.stdin, stdin, `${key} 의 표준 입력`);
  }
});
test("H2 ★ 지시가 인자로 가는 하네스에는 상한이 걸린다 — 리눅스가 인자 하나에 받는 양(131,072바이트)보다 작다", () => {
  const byArg = Object.keys(HEADLESS).filter((k) => HEADLESS[k]!.argv([], AT, "지시").includes("지시"));
  assert.deepEqual(byArg, ["antigravity"]);
  assert.deepEqual(Object.keys(HEADLESS).filter((k) => HEADLESS[k]!.promptViaArgv), byArg);
  assert.ok(ARGV_PROMPT_MAX < 131_072);
});

// ── 마지막 답 — 실측한 기록(2026-08-14)을 그대로 넣는다 ──
const lines = (...x: unknown[]): string => x.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join("\n");
const claude = lines({ type: "system", subtype: "init" }, { type: "assistant", message: { content: [{ type: "text", text: "중간" }] } }, { type: "result", result: "최종 답", is_error: false });
const codex = lines({ type: "thread.started", thread_id: "019f" }, { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "OK" } }, { type: "turn.completed", usage: { input_tokens: 1 } });
const agy = lines({ event: "init", conversation_id: "6368", init: {} }, { event: "step_update", step_update: { state: "DONE" } }, { event: "result", result: { conversation_id: "6368", status: "SUCCESS", response: "OK\n" } });
const grok = lines({ type: "system", subtype: "init", session_id: "019f", model: "grok-4.6" }, { type: "assistant", message: { id: "msg_0", role: "assistant", content: [{ type: "text", text: "2" }] } }, { type: "result", subtype: "success", is_error: false, result: "2", session_id: "019f", stop_reason: "end_turn" });
test("H3 ★ 답은 하네스마다 다른 줄에서 읽는다 — 다른 하네스의 규칙으로 읽으면 빈 글이다", () => {
  assert.equal(extractResult(claude, "claude"), "최종 답");
  assert.equal(extractResult(codex, "codex"), "OK", "마지막 줄은 쓴 양이라 거기서 읽으면 안 된다");
  assert.equal(extractResult(agy, "antigravity"), "OK\n");
  assert.equal(extractResult(grok, "grok"), "2");
  assert.equal(HEADLESS.claude!.extract(agy), ""); assert.equal(HEADLESS.antigravity!.extract(claude), ""); assert.equal(HEADLESS.antigravity!.extract(grok), "");
});
test("H4 ★ Codex 가 한도에 닿아 끝나면 그 문장이 요약이다 — 다른 실패의 문장은 싣지 않는다", () => {
  //  실측(org_task 31223, 2026-12-24). 샌드박스 판은 뒤에 종료 줄이 하나 더 붙는다.
  const LIMIT = "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 27th, 2026 5:26 AM.";
  const failed = (message: string): string => lines({ type: "thread.started", thread_id: "01a2" }, { type: "turn.started" }, { type: "error", message }, { type: "turn.failed", error: { message } });
  const end = '{"type":"lvly_task_end","nonce":"n","exit_code":"exited","exit_status":"1","result":"exit-code"}';
  assert.equal(extractResult(lines(failed(LIMIT), end), "codex"), LIMIT);
  assert.equal(extractResult(lines(failed("unexpected status 401 Unauthorized"), end), "codex"), end, "요약에 실으면 인증 실패 판정이 업무를 끈다");
  assert.equal(extractResult(lines({ type: "error", message: LIMIT }, codex), "codex"), "OK", "답이 나온 판은 답이 요약이다");
  assert.equal(extractResult(lines({ type: "item.completed", item: { type: "agent_message", text: "자료를 읽겠습니다" } }, failed(LIMIT), end), "codex"), LIMIT, "일하다가 한도에 닿으면 앞의 말이 아니라 한도가 요약이다");
});
test("H5 답이 없으면 마지막 줄, 기록이 비었으면 빈 글", () => {
  assert.equal(extractResult("첫 줄\n끊긴 줄\n\n", "claude"), "끊긴 줄"); assert.equal(extractResult("", "claude"), "");
});
