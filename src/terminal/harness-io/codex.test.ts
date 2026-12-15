// codex rollout 파서 계약 (#1759) — 사양·엣지 표: 스크래치 spec.md "codex read 축"(실측 box-yoon-355e7d10 파일).
//  줄 원문은 전부 실측 rollout 에서 딴 것(필드 축약만) — 지어내지 않는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCodex, codexComposerState } from "./codex.js";
import type { ChatAssistantLine, ChatSystemLine, ChatUserLine } from "./chat-line.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };
const L = (o: unknown): string => JSON.stringify(o);

t("E1 user_message → user 줄(사람 말의 정본 채널)", () => {
  const { lines } = parseCodex(L({ timestamp: "2026-08-18T11:11:07.007Z", type: "event_msg", payload: { type: "user_message", message: "현재 폴더에서 ls -la 를 실행해서 보여줘", images: [] } }) + "\n", {});
  assert.equal(lines.length, 1);
  const u = lines[0] as ChatUserLine;
  assert.equal(u.type, "user");
  assert.equal(u.message.content, "현재 폴더에서 ls -la 를 실행해서 보여줘");
  assert.equal(u.timestamp, "2026-08-18T11:11:07.007Z");
});

t("E2 response_item message role=assistant output_text → assistant text", () => {
  const { lines } = parseCodex(L({ timestamp: "2026-08-18T11:11:23.000Z", type: "response_item", payload: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "배달확인" }] } }) + "\n", {});
  assert.equal(lines.length, 1);
  const a = lines[0] as ChatAssistantLine;
  assert.equal(a.type, "assistant");
  assert.deepEqual(a.message.content, [{ type: "text", text: "배달확인" }]);
});

t("E3 role=developer·user 의 response_item message 는 버린다(주입·중복 채널)", () => {
  const text = [
    L({ timestamp: "t", type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "<permissions instructions>..." }] } }),
    L({ timestamp: "t", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions ..." }] } }),
  ].join("\n") + "\n";
  assert.equal(parseCodex(text, {}).lines.length, 0);
});

t("E4 event_msg agent_message 는 버린다(assistant response_item 과 중복)", () => {
  const { lines } = parseCodex(L({ timestamp: "t", type: "event_msg", payload: { type: "agent_message", message: "현재 작업 폴더의 숨김 파일까지 확인하겠습니다.", phase: "commentary" } }) + "\n", {});
  assert.equal(lines.length, 0);
});

t("E5 custom_tool_call → assistant tool_use(id=call_id·name·input 보존)", () => {
  const { lines } = parseCodex(L({ timestamp: "t", type: "response_item", payload: { type: "custom_tool_call", id: "ctc_1", call_id: "call_gzfG", name: "exec", input: "const r = await tools.exec_command({\"cmd\":\"ls -la\"});" } }) + "\n", {});
  const a = lines[0] as ChatAssistantLine;
  assert.equal(a.type, "assistant");
  const b = a.message.content[0] as { type: string; id: string; name: string; input: unknown };
  assert.equal(b.type, "tool_use");
  assert.equal(b.id, "call_gzfG");
  assert.equal(b.name, "exec");
  assert.match(String(b.input), /ls -la/);
});

t("E6 custom_tool_call_output → user tool_result(output[].text 이어붙임)", () => {
  const { lines } = parseCodex(L({ timestamp: "t", type: "response_item", payload: { type: "custom_tool_call_output", call_id: "call_gzfG", output: [{ type: "input_text", text: "Script completed\n" }, { type: "input_text", text: "total 48\n" }] } }) + "\n", {});
  const u = lines[0] as ChatUserLine;
  assert.equal(u.type, "user");
  const b = (u.message.content as Array<{ type: string; tool_use_id: string; content: string }>)[0];
  assert.equal(b.type, "tool_result");
  assert.equal(b.tool_use_id, "call_gzfG");
  assert.equal(b.content, "Script completed\ntotal 48\n");
});

t("E7 task_started→task_complete → turn_duration(durationMs=시각차) · 시작 줄 자체는 화면에 안 낸다", () => {
  const text = [
    L({ timestamp: "2026-08-18T11:10:58.598Z", type: "event_msg", payload: { type: "task_started", turn_id: "01a01491" } }),
    L({ timestamp: "2026-08-18T11:11:23.470Z", type: "event_msg", payload: { type: "task_complete", turn_id: "01a01491", last_agent_message: "..." } }),
  ].join("\n") + "\n";
  const { lines } = parseCodex(text, {});
  assert.equal(lines.length, 1);
  const s = lines[0] as ChatSystemLine;
  assert.equal(s.subtype, "turn_duration");
  assert.equal(s.durationMs, Date.parse("2026-08-18T11:11:23.470Z") - Date.parse("2026-08-18T11:10:58.598Z"));
});

t("E8 task_complete 만(창 경계로 짝 잃음) → durationMs 없이 turn_duration", () => {
  const { lines } = parseCodex(L({ timestamp: "2026-08-18T11:11:23.470Z", type: "event_msg", payload: { type: "task_complete", turn_id: "x" } }) + "\n", {});
  const s = lines[0] as ChatSystemLine;
  assert.equal(s.subtype, "turn_duration");
  assert.equal(s.durationMs, undefined);
});

t("E9 미지 줄(session_meta·token_count·reasoning)·깨진 JSON 은 무시하고 죽지 않는다", () => {
  const text = [
    L({ timestamp: "t", type: "session_meta", payload: { session_id: "01a01491", cwd: "/w" } }),
    L({ timestamp: "t", type: "event_msg", payload: { type: "token_count", info: {} } }),
    L({ timestamp: "t", type: "response_item", payload: { type: "reasoning", encrypted_content: "gAAAA" } }),
    "{깨진 json",
    L({ timestamp: "t", type: "event_msg", payload: { type: "user_message", message: "살아있나" } }),
  ].join("\n") + "\n";
  const { lines } = parseCodex(text, {});
  assert.equal(lines.length, 1);
  assert.equal((lines[0] as ChatUserLine).message.content, "살아있나");
});

t("E10 빈 message·공백 output_text 는 줄을 만들지 않는다", () => {
  const text = [
    L({ timestamp: "t", type: "event_msg", payload: { type: "user_message", message: "  " } }),
    L({ timestamp: "t", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: " " }] } }),
  ].join("\n") + "\n";
  assert.equal(parseCodex(text, {}).lines.length, 0);
});

t("E11 thread_settings_applied.model → 이후 assistant 줄의 model 칩", () => {
  const text = [
    L({ timestamp: "t", type: "event_msg", payload: { type: "thread_settings_applied", thread_settings: { model: "gpt-5.6-terra" } } }),
    L({ timestamp: "t", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "안녕" }] } }),
  ].join("\n") + "\n";
  const { lines } = parseCodex(text, {});
  assert.equal((lines[0] as ChatAssistantLine).message.model, "gpt-5.6-terra");
});

t("E12 창 이어 읽기 — task_started 가 앞 창에 있어도 state 로 durationMs 가 이어진다", () => {
  const w1 = parseCodex(L({ timestamp: "2026-08-18T11:10:58.598Z", type: "event_msg", payload: { type: "task_started" } }) + "\n", {});
  assert.equal(w1.lines.length, 0);
  const w2 = parseCodex(L({ timestamp: "2026-08-18T11:11:23.470Z", type: "event_msg", payload: { type: "task_complete" } }) + "\n", w1.state);
  assert.equal((w2.lines[0] as ChatSystemLine).durationMs, Date.parse("2026-08-18T11:11:23.470Z") - Date.parse("2026-08-18T11:10:58.598Z"));
});

// ── #4135 사람 발화 채널 (실측 2026-09-24, codex 0.153.4 · 0.149.1) ──────────────────────────
//  줄 원문은 실제 rollout 에서 딴 것(필드 축약만). 이 표가 깨지면 codex 대화창에서 **사람이 친 말이 사라진다**.
const RI_USER = (text: string, ts = "2026-09-24T01:29:25.402Z"): string =>
  L({ timestamp: ts, type: "response_item", payload: { type: "message", id: "msg_1", role: "user", content: [{ type: "input_text", text }] } });
const UM = (message: string, ts = "2026-09-24T01:29:25.457Z"): string =>
  L({ timestamp: ts, type: "event_msg", payload: { type: "user_message", message } });

t("[E13] 0.153.4 — 사람 말은 response_item(role=user) 에만 있다. 그걸 읽는다", () => {
  const { lines } = parseCodex([RI_USER("1부터 20까지 천천히 세어줘")].join("\n"), {});
  assert.equal(lines.length, 1);
  assert.equal((lines[0] as ChatUserLine).message.content, "1부터 20까지 천천히 세어줘");
});

t("[E14] 주입문은 사람 말이 아니다 — AGENTS.md 지침·환경·플러그인 래퍼", () => {
  const injected = [
    "# AGENTS.md instructions\n\n<INSTRUCTIONS># 라이블리 컨텍스트…",
    "<environment_context>\n  <current_date>2026-09-24</current_date>\n</environment_context>",
    "<recommended_plugins> Here is a list…",
  ];
  const { lines } = parseCodex(injected.map((x) => RI_USER(x)).join("\n"), {});
  assert.deepEqual(lines, []);
});

t("[E15] 옛 판(0.149.1)의 이중 기록 — RI 와 user_message 에 같은 말이 오면 한 번만 보인다", () => {
  const { lines } = parseCodex([RI_USER("하이염"), UM("하이염")].join("\n"), {});
  assert.equal(lines.length, 1, L(lines));
  assert.equal((lines[0] as ChatUserLine).message.content, "하이염");
});

t("[E16] 다른 말이면 둘 다 보인다(접기는 «같은 글이 연달아 올 때» 뿐)", () => {
  const { lines } = parseCodex([RI_USER("하이염"), UM("안녕")].join("\n"), {});
  assert.equal(lines.length, 2);
});

t("[E17] 실측 rollout 파일 한 벌 — 사람이 친 말만 순서대로 나온다", () => {
  //  실측 원문은 src 에만 있다(빌드가 dist 로 안 옮긴다) — 다른 fixture 시험과 같은 규약으로 되짚는다.
  const raw = readFileSync(new URL("../__fixtures__/codex-rollout-prompts.jsonl", import.meta.url).pathname.replace("/dist/", "/src/"), "utf8");
  const { lines } = parseCodex(raw, {});
  const users = lines.filter((l) => l.type === "user").map((l) => String((l as ChatUserLine).message.content));
  //  이 파일엔 사람 말 3건 + AGENTS.md 주입 1건이 같은 채널(role=user)로 섞여 있다 — 주입만 빠진다.
  assert.equal(users.length, 3, L(users));
  assert.equal(users[0], "aaa\nbbb");
  assert.ok(users[1].startsWith("답 없이 이 주소만"), users[1]);
  assert.equal(users[2], "1부터 20까지 천천히 세어줘");
  assert.ok(!users.some((u) => u.includes("AGENTS.md instructions")), "주입문이 사람 말로 새어 나왔다");
});

t("E11b #5332 thread_settings_applied.reasoning_effort → assistant 줄의 effort(상단 «지금» 칸)", () => {
  //  실측 0.166.0 rollout: `/model --reasoning=high` 뒤 다음 thread_settings_applied 에 reasoning_effort:"high"
  const text = [
    L({ timestamp: "t", type: "event_msg", payload: { type: "thread_settings_applied", thread_settings: { model: "gpt-6-luna", reasoning_effort: "high" } } }),
    L({ timestamp: "t", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] } }),
  ].join("\n") + "\n";
  const a = parseCodex(text, {}).lines[0] as ChatAssistantLine;
  assert.equal(a.message.model, "gpt-6-luna");
  assert.equal(a.effort, "high");
  //  없으면 칩을 지어내지 않는다
  const b = parseCodex(L({ timestamp: "t", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] } }) + "\n", {}).lines[0] as ChatAssistantLine;
  assert.equal(b.effort, undefined);
});

//  #5332 — 입력칸 판정. 화면은 전부 codex-cli 0.166.0 을 tmux 에 띄워 capture-pane 으로 딴 그대로다(경로만 줄임).
const BANNER = ["", "  >_ OpenAI Codex (v0.166.0)", "     /tmp/cx", "", "  /review - review any changes and find issues", "", ""];
const FOOT = "  GPT-6-Luna low · /tmp/cx                                     ⚠ 2 warnings · f2 to view";
t("C1 빈 입력칸(안내문) → empty — 처음·이어 묻기 두 안내문", () => {
  assert.equal(codexComposerState([...BANNER, "› Ask Codex to do anything", "", FOOT, ""].join("\n")), "empty");
  assert.equal(codexComposerState([...BANNER, "› Ask a follow-up question", "", FOOT].join("\n")), "empty");
  assert.equal(codexComposerState([...BANNER, "› Ask Codex to do any…", "", FOOT].join("\n")), "empty");
});
t("C2 한 줄 치던 글 → draft", () => {
  assert.equal(codexComposerState([...BANNER, "› hello draft", "", FOOT].join("\n")), "draft");
});
t("C3 여러 줄(Ctrl+J) 치던 글 → draft — 둘째 줄이 두 칸 들여쓰기", () => {
  assert.equal(codexComposerState([...BANNER, "› line one", "  line two", "", FOOT].join("\n")), "draft");
});
t("C4 턴이 도는 중 — 대화 기록의 «› 사람 말» 이 아니라 맨 아래 입력칸을 본다", () => {
  const busy = [...BANNER, "› Run this shell command: sleep 15; echo ok", "", "", "• Working (4s • esc to interrupt) · Running hooks", "", "", "› Ask Codex to do anything", "", FOOT];
  assert.equal(codexComposerState(busy.join("\n")), "empty");
  const busyDraft = [...BANNER, "› Run this shell command: sleep 15; echo ok", "", "", "• Working (5s • esc to interrupt) · Running hooks", "", "", "› typing while busy", "", "  tab to queue message                                   100% context left"];
  assert.equal(codexComposerState(busyDraft.join("\n")), "draft");
});
t("C5 입력칸이 없거나(셸·부팅) 번호 메뉴(대화상자)면 unknown — 아무것도 넣지 않는 쪽", () => {
  assert.equal(codexComposerState("user@box ~ % \n"), "unknown");
  assert.equal(codexComposerState(["  Select Model and Effort", "  1. GPT-6.1-Sol   Latest", "› 5. GPT-5.6-Terra (current)", "  enter select · esc back"].join("\n")), "unknown");
  assert.equal(codexComposerState(""), "unknown");
});
t("C6 발치가 빈 줄 없이 바로 붙어도 그걸 이어지는 줄로 읽지 않는다", () => {
  assert.equal(codexComposerState(["› Ask Codex to do anything", "  GPT-6-Luna low · /tmp", "  ? for shortcuts"].join("\n")), "empty");
});

// ── #6302 function_call — 보조 에이전트(multi-agent) · 사람에게 묻기 · 기다리기 ────────────────────────────────
//  실측(2026-12-15, 이 맥 ~/.codex/sessions 10~12월 · 0.172.0): response_item/function_call 은 name 과 namespace 를 따로 싣는다
//   (collaboration::spawn_agent 10 · wait_agent 8 · send_message 19 · followup_task 5 · request_user_input_async 18 · wait 932 · clock::sleep 361).
//   훅이 보는 `collaborationspawn_agent` 는 그 둘을 이은 이름이다(harness-registry fork). arguments 는 **JSON 문자열**이고,
//   multi_agent_v2 의 과제·메시지 본문(message)은 암호문(Fernet `gAAAAA…`)이다 — 그건 화면에 절대 싣지 않는다.
//  종전 파서는 function_call 을 통째로 버려, 보조 에이전트를 띄우고 기다린 일과 사람에게 물은 일이 대화창에서 안 보였다.
const CIPHER = "gAAAAABrIPr-YxO-fN7cy-WRm3nxQl-vv4u0kWpa3WleuqSZRl3Eg9FpX1t5GAm_AU4dOzeyq_VCOH7wuEq3ScT4R3sU9b6EPPRMRnzx4SX0Ij0yKkXn15cNV46tSjdGnu_8KY6vtKzdnNUTb4c2JRHD_vHJ";
const FC = (name: string, args: unknown, extra: Record<string, unknown> = {}): string => L({ timestamp: "2026-12-15T08:32:10.000Z", type: "response_item",
  payload: { type: "function_call", status: "completed", id: "fc_0ae8", name, arguments: typeof args === "string" ? args : JSON.stringify(args), call_id: "call_03ee", internal_chat_message_metadata_passthrough: { turn_id: "01a278d4" }, ...extra } });
const FCO = (output: unknown): string => L({ timestamp: "2026-12-15T08:32:11.000Z", type: "response_item", payload: { type: "function_call_output", id: "fco_1", call_id: "call_03ee", output } });
const toolUse = (lines: ReturnType<typeof parseCodex>["lines"]): { id: string; name: string; input: Record<string, unknown> } => {
  const a = lines.find((l) => l.type === "assistant") as ChatAssistantLine | undefined;
  assert.ok(a, `assistant 줄이 없다: ${L(lines)}`);
  const b = a!.message.content[0] as { type: string; id: string; name: string; input: Record<string, unknown> };
  assert.equal(b.type, "tool_use");
  return b;
};

t("[F1] spawn_agent(v2 · collaboration) → claude 의 보조 에이전트(Agent) 모양 — 과제 이름 · 종류 · fork_turns, 암호문은 안 싣는다", () => {
  const { lines } = parseCodex(FC("spawn_agent", { task_name: "review", agent_type: "diff-reviewer", fork_turns: "none", message: CIPHER }, { namespace: "collaboration" }), {});
  assert.equal(lines.length, 1);
  const b = toolUse(lines);
  assert.equal(b.id, "call_03ee");
  assert.equal(b.name, "Agent", "화면이 claude 의 Agent 처럼 «종류(과제)» 로 그린다(web chat-tui tuiToolHead)");
  assert.deepEqual(b.input, { description: "review", subagent_type: "diff-reviewer", fork_turns: "none" });
  assert.doesNotMatch(L(lines), /gAAAAA/, "암호문이 새어 나왔다");
});

t("[F2] spawn_agent(v1 — 과제가 평문) → description 은 첫 줄, prompt 는 원문(claude Agent 의 prompt 자리)", () => {
  const { lines } = parseCodex(FC("spawn_agent", { message: "기록: 이번 턴 정리\n자세한 지시…", agent_type: "worker" }), {});
  assert.deepEqual(toolUse(lines).input, { description: "기록: 이번 턴 정리", subagent_type: "worker", prompt: "기록: 이번 턴 정리\n자세한 지시…" });
});

t("[F3] function_call_output(JSON 문자열) → user tool_result(call_id 로 짝)", () => {
  const { lines } = parseCodex(FCO("{\"task_name\":\"/root/review\"}"), {});
  const u = lines[0] as ChatUserLine;
  assert.equal(u.type, "user");
  assert.deepEqual(u.message.content, [{ type: "tool_result", tool_use_id: "call_03ee", content: "{\"task_name\":\"/root/review\"}" }]);
});

t("[F4] wait_agent · send_message · followup_task — 이름 그대로, 암호문 칸(message)만 빼고 싣는다", () => {
  assert.deepEqual(toolUse(parseCodex(FC("wait_agent", { timeout_ms: 60000 }, { namespace: "collaboration" }), {}).lines), { type: "tool_use", id: "call_03ee", name: "wait_agent", input: { timeout_ms: 60000 } });
  for (const name of ["send_message", "followup_task"]) {
    const { lines } = parseCodex(FC(name, { target: "review", message: CIPHER }, { namespace: "collaboration" }), {});
    assert.deepEqual(toolUse(lines).input, { target: "review" }, name);
    assert.doesNotMatch(L(lines), /gAAAAA/, `${name} 암호문`);
  }
});

t("[F5] request_user_input(_async) → claude 의 물어보기(AskUserQuestion) 모양 — 질문 · 선택지", () => {
  //  실측 0.172.0 async: questions[{title, options: string[]}] · 대화형(request_user_input): questions[{id, header, question, options[{label, description}]}]
  const asyncQ = toolUse(parseCodex(FC("request_user_input_async", { questions: [{ title: "읽기전용을 풀까요?", options: ["일반 모드로 전환", "그대로"] }] }), {}).lines);
  assert.equal(asyncQ.name, "AskUserQuestion");
  assert.deepEqual(asyncQ.input, { questions: [{ question: "읽기전용을 풀까요?", options: [{ label: "일반 모드로 전환" }, { label: "그대로" }] }] });
  const syncQ = toolUse(parseCodex(FC("request_user_input", { questions: [{ id: "q1", header: "배포", question: "지금 배포할까요?", options: [{ label: "예", description: "바로" }, { label: "아니오" }] }] }), {}).lines);
  assert.equal(syncQ.name, "AskUserQuestion");
  assert.deepEqual(syncQ.input, { questions: [{ question: "지금 배포할까요?", header: "배포", options: [{ label: "예", description: "바로" }, { label: "아니오" }] }] });
});

t("[F6] 실행 칸 기다리기(wait) — 출력이 블록 배열이어도 글을 잇는다(긴 명령의 마지막 출력이 여기 있다)", () => {
  const text = [FC("wait", { cell_id: "300", yield_time_ms: 1000 }),
    FCO([{ type: "input_text", text: "Script completed\nWall time 0.0 seconds\nOutput:\n" }, { type: "input_text", text: "group 0\n" }])].join("\n");
  const { lines } = parseCodex(text, {});
  assert.equal(lines.length, 2);
  assert.deepEqual(toolUse(lines).input, { cell_id: "300", yield_time_ms: 1000 });
  assert.deepEqual((lines[1] as ChatUserLine).message.content, [{ type: "tool_result", tool_use_id: "call_03ee", content: "Script completed\nWall time 0.0 seconds\nOutput:\ngroup 0\n" }]);
});

t("[F7] 깨진 arguments(모델이 지어낸 JSON 아닌 글)도 버리지 않는다 — 원문 그대로 · 결과 글 속 암호문은 가린다", () => {
  const raw = "{\" retrospectCal ExceptRC";
  assert.equal(toolUse(parseCodex(FC("wait", raw), {}).lines).input as unknown, raw);
  const { lines } = parseCodex(FCO(`{"message":"${CIPHER}","timed_out":false}`), {});
  assert.doesNotMatch(L(lines), /gAAAAA/, "결과 속 암호문");
  assert.match(String(((lines[0] as ChatUserLine).message.content as Array<{ content: string }>)[0].content), /"timed_out":false/);
});

t("[F8] call_id 가 없으면 짝을 지을 수 없다 — 버린다(custom_tool_call 과 같은 규칙)", () => {
  const noId = L({ timestamp: "t", type: "response_item", payload: { type: "function_call", name: "wait_agent", arguments: "{}" } });
  assert.equal(parseCodex(noId, {}).lines.length, 0);
});

console.log(`harness-io/codex: ${pass} passed`);
