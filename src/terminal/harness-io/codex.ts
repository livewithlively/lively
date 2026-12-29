// Codex 세션 I/O 어댑터 (#1746 #1759) — rollout jsonl → 공통 ChatLine.
//
//  ── 실측(codex 0.146.0, 2026-08-18, ~/.codex/sessions 실파일 box-yoon-355e7d10) ──
//  · 파일: ~/.codex/sessions/<Y>/<M>/<D>/rollout-<ts>-<session_id>.jsonl — 이름에 시각이 들어 규약(pathFor)으로 못 만든다.
//    경로는 훅 보고(transcript_path → work-flag → POST …/claude-uuid)로만 온다. append-only ndjson.
//  ★ 갱신(0.153.4, 2026-09-24 — #4135): **사람 말의 채널이 바뀌었다.**
//    0.149.1 까지는 `event_msg/user_message` 와 `response_item(role=user)` 에 같은 말이 둘 다 실렸고, 그래서 이 파서는
//    앞의 것만 정본으로 삼고 뒤의 것(주입이 섞인다)을 통째로 버렸다. 0.153.4 에는 **user_message 가 아예 없다**
//    (실측: 최근 rollout 16벌 중 9월 파일 전부에 0건) — 그 결과 현행 codex 세션은 대화창·질문 목록·아웃박스 에코에서
//    **사람이 친 말이 통째로 안 보였다**. 이제 둘 다 읽고, RI 쪽은 주입 모양(isInjectedUserText)을 걸러내며,
//    옛 판의 이중 기록은 «같은 글이 연달아 오면 한 번만» 으로 접는다.
//  · 줄: {timestamp(ISO), type, payload}. 화면에 뜻이 있는 것(실측):
//      response_item/message{role:"user"}                    → user (현행 정본 — 주입문은 걸러낸다)
//      event_msg/user_message{message}                       → user (옛 판 채널 — RI 와 겹치면 접는다)
//      response_item/message{role:"assistant", content:[{type:"output_text",text}]} → assistant text
//      response_item/custom_tool_call{call_id,name,input}    → assistant tool_use
//      response_item/custom_tool_call_output{call_id,output:[{text}]} → user tool_result
//      response_item/function_call{call_id,name,namespace,arguments(JSON 문자열)} → assistant tool_use (#6302 — 아래 codexFunctionCall)
//      response_item/function_call_output{call_id,output(문자열|블록 배열)} → user tool_result
//      event_msg/task_started · task_complete                → 턴 경계 — system turn_duration(시각차). 시작은 state 에만.
//  · 버리는 것: response_item/message role=developer(주입) · event_msg/agent_message(assistant 와 중복 채널) ·
//    reasoning(encrypted_content 뿐 — 생각 원문이 없다) · token_count · world_state 등.
//  · 승인 UI 는 2026-09-24 에 실측했다(answer 주석) — 종전엔 미실측이라 answer=null 이었다.
import path from "node:path";
import type { HarnessSessionAdapter } from "./adapter.js";
import { RUN_FROM_SCREEN_LINES } from "./screen-run.js";   // #4502 — 실행 상태는 맨 아래 몇 줄만
import { isoOf, parseJsonLines, type ChatBlock, type ChatLine, type ParseState } from "./chat-line.js";

// #4502 — 도는 턴의 상태줄(실측 fixture «• Working (2s • esc to interrupt)»). 괄호 안이 «경과 시간 … • esc to interrupt» 여야 한다.
const CODEX_WORKING = /^\s*[•◦]\s.*\(\s*\d[^)]*•\s*esc to interrupt\s*\)\s*$/i;

const asObj = (v: unknown): Record<string, any> | null => (v && typeof v === "object" && !Array.isArray(v)) ? v as Record<string, any> : null;


/** `response_item/message` 의 글자 — content 블록(input_text·output_text)을 잇는다. */
function userTextOf(p: Record<string, any>): string {
  const out: string[] = [];
  for (const c of Array.isArray(p.content) ? p.content : []) {
    const co = asObj(c); if (!co) continue;
    const t = String(co.text ?? "");
    if (t) out.push(t);
  }
  return out.join("\n").trim();
}

/**
 * 이 «사람 채널» 글이 사실은 **주입**인가 (실측 2026-09-24 — 최근 rollout 16벌에서 나온 모양 전부):
 *  · `# AGENTS.md instructions …<INSTRUCTIONS>…`  — 조직·프로젝트 지침 주입
 *  · `<environment_context>…`                     — 날짜·환경 주입
 *  · `<recommended_plugins>…`                     — 플러그인 안내 주입
 * 일반화는 **여는 태그로 시작하는 글**까지만 한다(`<소문자_이름>`) — 주입 래퍼가 전부 그 모양이고, 사람이 친 말이
 * 그렇게 시작하는 일은 드물다(코드를 붙여넣을 땐 백틱이 앞에 온다). 더 넓히면 사람의 말을 삼킨다.
 */
function isInjectedUserText(t: string): boolean {
  return /^\s*(#\s*AGENTS\.md instructions\b|<[a-z][a-z0-9_]*>)/i.test(t);
}

// ── 입력칸에 치던 글이 있나 (#5332) ───────────────────────────────────────────────────
//  모델·추론강도 바꾸기는 입력칸에 `/model …` 한 줄을 쳐서 제출한다. 사람이 치던 글이 있으면 그 뒤에 붙어 **한 메시지로 나간다**
//  (실측 0.166.0). claude 는 Ctrl+S 로 치워 두지만(catalog runtimeDraftStash) codex 엔 그런 키가 없고, Ctrl+C 는 글이 있으면
//  지워 기록(↑)에 넣지만 **빈 입력칸이면 codex 를 끈다**(실측: 한 번에 «To continue this session, run: codex resume …» 로 종료).
//  그래서 «비었다» 가 확실할 때만 명령을 넣는다 — 이 판정이 그 근거다.
//  · 빈 입력칸은 흐린 안내문을 보여 준다. 0.166.0 바이너리에 든 안내문은 둘뿐이다(그 밖의 예시 문구는 없다 — strings 실측).
//  · 입력칸 = 맨 아래 «› » 행 + 그 아래 두 칸 들여쓴 이어지는 행들(빈 행에서 끝난다 — 그 아래가 발치다).
//  · 번호 메뉴(«› 1. …»)는 입력칸이 아니라 대화상자다 → unknown(아무것도 넣지 않는 쪽).
export const CODEX_COMPOSER_PLACEHOLDERS: readonly string[] = ["Ask Codex to do anything", "Ask a follow-up question"];
export type ComposerState = "empty" | "draft" | "unknown";
export function codexComposerState(pane: string): ComposerState {
  const rows = String(pane || "").split("\n").map((r) => r.replace(/\s+$/, ""));
  let at = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^›(\s|$)/.test(rows[i])) { at = i; break; }
  if (at < 0) return "unknown";
  const head = rows[at].replace(/^›\s?/, "").trim();
  if (/^\d+[.)]\s/.test(head)) return "unknown";
  const more = at + 1 < rows.length && /^ {2}\S/.test(rows[at + 1]) && !/^ {2}(GPT|gpt)-|context left|for shortcuts|to queue message/.test(rows[at + 1]);
  if (more) return "draft";
  if (!head || CODEX_COMPOSER_PLACEHOLDERS.includes(head)) return "empty";
  //  좁은 화면에서 안내문이 «…» 로 잘린 모양도 빈 입력칸이다(잘린 앞부분이 안내문의 머리와 같을 때만).
  const cut = head.endsWith("…") ? head.slice(0, -1).trimEnd() : "";
  if (cut.length >= 6 && CODEX_COMPOSER_PLACEHOLDERS.some((ph) => ph.startsWith(cut))) return "empty";
  return "draft";
}

/** 아웃박스가 명령을 넣지 않고 마감할 때 사람에게 보일 문장(#5332) — 라우트가 409 로 그대로 싣는다. */
export const CODEX_DRAFT_REFUSAL = "입력칸에 치던 글이 있어요 — Codex 는 치던 글을 잠깐 치워 둘 수 없어서, 그 글을 보내거나 지운 뒤 다시 골라 주세요";
export const CODEX_NOT_READY_REFUSAL = "Codex 입력칸이 보이지 않아요(목록·대화상자가 떠 있거나 아직 뜨는 중) — 닫은 뒤 다시 골라 주세요";

// ── #6302 function_call — 보조 에이전트(multi-agent) · 사람에게 묻기 · 기다리기 ────────────────────────────────
//  실측(2026-12-15, 이 맥 ~/.codex/sessions 10~12월 · 0.172.0): 코드 실행(exec)은 custom_tool_call 이지만, 나머지 도구는
//   response_item/function_call 로 온다 — name 과 namespace 가 따로다(collaboration::spawn_agent 10 · wait_agent 8 · send_message 19 ·
//   followup_task 5 · request_user_input_async 18 · 실행 칸 wait 932 · clock::sleep 361). 훅이 보는 `collaborationspawn_agent` 는 둘을
//   이은 이름이다(kit harness-registry fork). arguments 는 JSON **문자열**, 결과(function_call_output.output)는 문자열 또는 블록 배열이다.
//  종전 파서는 이 줄들을 통째로 버렸다 — 보조 에이전트를 띄우고 기다린 일 · 사람에게 물은 일 · 오래 돈 명령의 마지막 출력(wait)이
//   대화창에 안 보였다. claude 대화창은 같은 일을 Agent · AskUserQuestion 도구 호출로 그린다 — 화면(web chat-tui · session-tool-labels)이
//   그 모양을 이미 아니, 뜻이 같은 둘은 **그 모양으로 올린다**. 나머지는 이름 그대로 싣는다.
//  ⚠ multi_agent_v2 의 과제·메시지 본문(spawn_agent · send_message · followup_task 의 message)은 **암호문**(Fernet `gAAAAA…`)이다.
//   화면에 절대 싣지 않는다 — 통째로 암호문인 칸은 빼고, 글 속에 섞인 암호문은 가린다(결과 글도 같다).
const CIPHER_RE = /gAAAAA[A-Za-z0-9_-]{20,}={0,2}/g;
const CIPHER_ONLY_RE = /^\s*gAAAAA[A-Za-z0-9_-]{20,}={0,2}\s*$/;
const CIPHER_MASK = "(암호화된 내용)";
const maskCipher = (s: string): string => s.replace(CIPHER_RE, CIPHER_MASK);
/** 값 속 암호문을 걷는다 — 통째로 암호문인 칸은 빼고(undefined), 글 속에 섞인 것은 가린다. */
function scrubCipher(v: unknown): unknown {
  if (typeof v === "string") return CIPHER_ONLY_RE.test(v) ? undefined : maskCipher(v);
  if (Array.isArray(v)) return v.map(scrubCipher).filter((x) => x !== undefined);
  const o = asObj(v);
  if (!o) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(o)) { const y = scrubCipher(x); if (y !== undefined) out[k] = y; }
  return out;
}
const strOf = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/** 여러 줄 과제의 첫 줄 — claude Agent 의 description(짧은 제목) 자리. */
const headLine = (s: string): string => { const l = s.split("\n").map((x) => x.trim()).find(Boolean) ?? ""; return l.length > 80 ? l.slice(0, 79) + "…" : l; };

/** function_call 한 건 → 화면이 그릴 도구 호출(이름 · 입력). 입력엔 암호문이 없다. */
export function codexFunctionCall(name: string, rawArgs: unknown): { name: string; input: unknown } {
  let parsed: unknown = rawArgs;
  if (typeof rawArgs === "string") { try { parsed = JSON.parse(rawArgs); } catch { parsed = rawArgs; } }
  const a = scrubCipher(parsed) ?? "";
  const o = asObj(a);
  if (!o) return { name, input: a };                                  // JSON 이 아닌 인자 — 원문(암호문만 가린) 그대로(custom_tool_call 처럼)
  if (name === "spawn_agent") {
    //  v2: task_name([a-z0-9_]) · agent_type · fork_turns(부모 대화를 몇 턴 물려주나) · message(암호문 — 위에서 이미 빠졌다)
    //  v1: message(평문 과제) · agent_type — 평문이면 claude Agent 의 prompt 자리에 싣는다.
    const prompt = strOf(o.message);
    return {
      name: "Agent",
      input: {
        description: strOf(o.task_name) || headLine(prompt),
        ...(strOf(o.agent_type) ? { subagent_type: strOf(o.agent_type) } : {}),
        ...(o.fork_turns !== undefined ? { fork_turns: o.fork_turns } : {}),
        ...(strOf(o.model) ? { model: strOf(o.model) } : {}),
        ...(prompt ? { prompt } : {}),
      },
    };
  }
  if (name === "request_user_input" || name === "request_user_input_async") {
    //  실측 0.172.0 async: questions[{title, options: string[]}] · 대화형: questions[{id, header, question, options[{label, description}]}]
    const qs = Array.isArray(o.questions) ? o.questions : [];
    return {
      name: "AskUserQuestion",
      input: {
        questions: qs.map((q) => {
          const qo = asObj(q) ?? {};
          const options = (Array.isArray(qo.options) ? qo.options : []).map((op) => {
            if (typeof op === "string") return { label: op };
            const oo = asObj(op) ?? {};
            return { label: strOf(oo.label), ...(strOf(oo.description) ? { description: strOf(oo.description) } : {}) };
          });
          return { question: strOf(qo.question) || strOf(qo.title), ...(strOf(qo.header) ? { header: strOf(qo.header) } : {}), options };
        }),
      },
    };
  }
  return { name, input: o };
}

/** function_call_output.output → 결과 글. 문자열이거나 블록 배열(실행 칸 wait — input_text/output_text)이다. 암호문은 가린다. */
function functionOutputText(out: unknown): { text: string; isError: boolean } {
  if (typeof out === "string") return { text: maskCipher(out), isError: false };
  if (Array.isArray(out)) {
    const parts: string[] = [];
    for (const c of out) {
      const co = asObj(c);
      if (typeof co?.text === "string") parts.push(co.text);
      else if (co?.type === "input_image" || co?.type === "image") parts.push("\n[이미지]\n");
    }
    return { text: maskCipher(parts.join("")), isError: false };
  }
  //  옛 꼴(FunctionCallOutputPayload{content, success}) — 실측 파일엔 없지만 실패 표시는 살린다.
  const o = asObj(out);
  if (o) {
    const body = Array.isArray(o.content) ? functionOutputText(o.content).text : typeof o.content === "string" ? o.content : JSON.stringify(o);
    return { text: maskCipher(body), isError: o.success === false || o.isError === true };
  }
  return { text: "", isError: false };
}

// 0.177.4 — exec 안에서 여러 도구가 돌 수 있고, wait 이후에 끝나기도 한다.
// exec-* 완료 항목의 제목만 보탠다. 일반 call_id의 중복, MCP 원문과 내부 메시지는 싣지 않는다.
function completedActivity(item: unknown): ChatBlock | null {
  const i = asObj(item);
  // 시작은 spawn_agent와 그 결과로 그린다. 완료 알림은 턴이 끝난 뒤에도 별도로 온다.
  if (i?.type === "SubAgentActivity" && i.kind === "completed" && strOf(i.agent_path)) {
    return { type: "tool_activity", name: "agent_completed", detail: headLine(maskCipher(strOf(i.agent_path))) };
  }
  if (!i || !strOf(i.id).startsWith("exec-")) return null;
  const status = i.status === "failed" || (typeof i.exit_code === "number" && i.exit_code !== 0) ? { is_error: true } : {};
  if (i.type === "McpToolCall" && strOf(i.tool)) {
    return { type: "tool_activity", name: [strOf(i.server), strOf(i.tool)].filter(Boolean).join("."), ...status };
  }
  if (i.type !== "CommandExecution") return null;
  const cmd = i.command;
  const text = Array.isArray(cmd) ? (cmd.length === 3 && /^-[il]*c$/.test(cmd[1]) ? strOf(cmd[2]) : cmd.join(" ")) : strOf(cmd);
  return { type: "tool_activity", name: "exec_command", detail: headLine(maskCipher(text)), ...status };
}

export function parseCodex(text: string, state: ParseState): { lines: ChatLine[]; state: ParseState } {
  const st: ParseState = { ...state };
  const lines: ChatLine[] = [];
  const assistant = (timestamp: string, content: ChatBlock[], phase?: unknown): void => {
    const stage = phase === "commentary" || phase === "final_answer" ? phase : undefined;
    lines.push({ type: "assistant", timestamp, message: { role: "assistant", content, model: st.model as string | undefined, ...(stage && { phase: stage }) },
      ...(st.effort ? { effort: String(st.effort) } : {}),
      ...(st.version ? { version: String(st.version) } : {}), ...(st.cwd ? { cwd: String(st.cwd) } : {}) });
    delete st.version;
    delete st.cwd;
  };
  for (const raw of parseJsonLines(text)) {
    const o = asObj(raw); if (!o) continue;
    const p = asObj(o.payload); if (!p) continue;
    const ts = isoOf(o.timestamp);
    const top = String(o.type || "");
    if (top === "session_meta") {
      st.version = strOf(p.cli_version);
      st.cwd = strOf(p.cwd);
    } else if (top === "event_msg") {
      const k = String(p.type || "");
      if (k === "user_message") {
        const t = String(p.message ?? ""); if (!t.trim()) continue;
        //  옛 판(0.149.1)은 같은 말을 RI 와 여기 **둘 다** 적는다(RI 가 먼저). 그대로 두면 사람의 말이 두 번 보인다.
        if (st.lastUser === t.trim()) { delete st.lastUser; continue; }
        lines.push({ type: "user", timestamp: ts, message: { role: "user", content: t } });
      } else if (k === "item_completed") {
        const activity = completedActivity(p.item);
        if (activity) assistant(ts, [activity]);
      } else if (k === "turn_aborted") {
        lines.push({ type: "system", subtype: "interrupted", timestamp: ts });
        delete st.turnStartMs;
      } else if (k === "context_compacted") {
        lines.push({ type: "system", subtype: "compact", timestamp: ts });
      } else if (k === "task_started") {
        const ms = Date.parse(String(o.timestamp || ""));
        if (Number.isFinite(ms)) st.turnStartMs = ms;
      } else if (k === "task_complete") {
        const endMs = Date.parse(String(o.timestamp || ""));
        const startMs = typeof st.turnStartMs === "number" ? st.turnStartMs : 0;
        const durationMs = typeof p.duration_ms === "number" && Number.isFinite(p.duration_ms) && p.duration_ms >= 0
          ? p.duration_ms : Number.isFinite(endMs) && startMs && endMs >= startMs ? endMs - startMs : undefined;
        lines.push({ type: "system", subtype: "turn_duration", timestamp: ts, ...(durationMs !== undefined ? { durationMs } : {}) });
        delete st.turnStartMs;
      } else if (k === "thread_settings_applied") {
        const m = asObj(p.thread_settings)?.model;
        if (typeof m === "string" && m) st.model = m;
        //  #5332 — 추론강도도 여기 실린다(실측 0.166.0: thread_settings.reasoning_effort). 화면 상단 «지금» 칸이 이 값을 따른다
        //   (`/model --reasoning=high` 뒤 다음 턴부터 «high»). 없으면 종전처럼 비워 둔다.
        const e = asObj(p.thread_settings)?.reasoning_effort;
        if (typeof e === "string" && e) st.effort = e;
      }
      // agent_message(중복) · token_count 등 → 버린다
    } else if (top === "response_item") {
      const k = String(p.type || "");
      if (k === "message") {
        //  ★ 사람 발화의 채널이 판마다 다르다 (실측 2026-09-24, #4135):
        //   · 0.149.1 — `response_item(role=user)` 와 `event_msg/user_message` 에 **둘 다** 실린다(RI 가 먼저).
        //   · 0.153.4 — `event_msg/user_message` 가 **아예 없다**. RI 만 남는다.
        //   종전엔 user_message 만 정본으로 보고 RI 를 통째로 버렸다 — 그래서 현행 codex 에서는 **사람이 친 말이
        //   화면에서 통째로 사라졌다**(대화창·질문 목록·아웃박스 에코 확인이 같은 자리를 본다).
        //   그래서 RI 를 읽되, **주입문을 걸러낸다**(그것이 종전에 RI 를 못 믿은 이유다):
        //   실측된 주입 모양은 `# AGENTS.md instructions …`, `<environment_context>…`, `<recommended_plugins>…` 이다.
        const role = String(p.role || "");
        if (role === "user") {
          const t = userTextOf(p);
          if (!t || isInjectedUserText(t)) continue;
          st.lastUser = t;                                    // 옛 판의 중복(user_message)을 아래에서 가려내는 표식
          lines.push({ type: "user", timestamp: ts, message: { role: "user", content: t } });
          continue;
        }
        if (role !== "assistant") continue;                   // developer 채널은 주입(사람이 친 말이 아니다)
        const blocks: ChatBlock[] = [];
        for (const c of Array.isArray(p.content) ? p.content : []) {
          const co = asObj(c); if (!co) continue;
          const t = String(co.text ?? "");
          if (co.type === "output_text" && t.trim()) blocks.push({ type: "text", text: t });
        }
        if (blocks.length) assistant(ts, blocks, p.phase);
      } else if (k === "custom_tool_call") {
        const id = String(p.call_id || p.id || ""); if (!id) continue;
        assistant(ts, [{ type: "tool_use", id, name: String(p.name || "tool"), input: scrubCipher(p.input) ?? {} }]);
      } else if (k === "function_call") {
        //  #6302 — 보조 에이전트 · 묻기 · 기다리기(위 codexFunctionCall 머리말). 짝(call_id)이 없으면 결과와 이을 수 없어 버린다.
        const id = String(p.call_id || p.id || ""); if (!id) continue;
        const call = codexFunctionCall(String(p.name || "tool"), p.arguments);
        assistant(ts, [{ type: "tool_use", id, ...call }]);
      } else if (k === "function_call_output" || k === "custom_tool_call_output") {
        const id = String(p.call_id || ""); if (!id) continue;
        const { text: body, isError } = functionOutputText(p.output);
        lines.push({ type: "user", timestamp: ts, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: body, ...(isError ? { is_error: true } : {}) }] } });
      }
      // reasoning(암호화) 등 → 버린다
    }
    //  #5332 — turn_context 는 **매 턴 머리**에 그 턴이 실제로 쓰는 모델·추론강도를 싣는다(실측 0.157.1·0.166.0: payload.model ·
    //   payload.effort). 0.157.1 은 thread_settings_applied 를 세션 시작에 안 적어서(실측 — 바꿀 때만 한 번), 이것을 안 읽으면
    //   «지금» 칸이 띄울 때 플래그로만 남았다. 이어 열기로 플래그가 바뀐 뒤에도 옛 thread_settings_applied 가 아니라 이 값이 이긴다.
    if (top === "turn_context") {
      if (strOf(p.cwd)) st.cwd = strOf(p.cwd);
      const m = p.model, e = p.effort;
      if (typeof m === "string" && m) st.model = m;
      if (typeof e === "string" && e) st.effort = e;
    }
  }
  return { lines, state: st };
}

/**
 * #6302 — codex 대화 파일 이름 `rollout-<YYYY-MM-DDTHH-MM-SS>-<대화 id>.jsonl` → 대화 id(아니면 null).
 *  실측(2026-12-15, 이 맥 ~/.codex/sessions 253벌 · codex 0.137.0 ~ 0.172.0): 이름의 대화 id = 첫 줄 session_meta.payload.id 253/253
 *  (훅이 보고하는 그 값 — /claude-uuid 가 `transcript_path.includes(uuid)` 로 짝을 본다). 이름의 시각 = payload.timestamp 의
 *  **그 컴퓨터 현지 시각** 253/253(UTC 로는 0/253) · 날짜 칸 = 이름의 날짜 253/253.
 *  대화 id 칸은 **통째로** 읽는다 — 꼬리만 견주면 짧은 id 가 긴 id 의 끝과 맞는다(conv-probe findCodexRollout 와 같은 이유).
 */
const ROLLOUT_NAME_RE = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([A-Za-z0-9][A-Za-z0-9._-]*)\.jsonl$/;
export function codexRolloutConvId(name: string): string | null {
  const m = ROLLOUT_NAME_RE.exec(String(name || ""));
  return m ? m[1] : null;
}

/** 꼬리에서 **맨 아래** 커서 줄(`›`·`❯`·`>` 로 시작)이 번호 메뉴 줄인가(#5332 — screen 머리말). */
function numberedCursorLast(tail: readonly string[]): boolean {
  for (let i = tail.length - 1; i >= 0; i--) {
    const m = /^\s*[›❯>](?:\s+(.*))?$/.exec(String(tail[i] ?? ""));
    if (m) return /^\d+[.)]/.test(String(m[1] ?? "").trim());
  }
  return false;
}

export const codexIo: HarnessSessionAdapter = {
  key: "codex", label: "Codex",
  roots: (homes) => homes.map((h) => path.join(h, ".codex", "sessions")),
  filePattern: /^rollout-.*\.jsonl$/,
  pathFor: null,   // 파일 이름에 시각이 들어 규약으로 못 만든다 — 훅 보고 경로만
  convIdOk: null,  // 대화 id 규약 미확정 — 판단 보류(보고를 종전대로 받는다)
  parse: parseCodex,
  //  승인 키 — 실측 2026-09-24(codex 0.153.4, `--ask-for-approval on-request` 로 직접 띄워 재었다):
  //   화면은 "Would you like to run the following command?" + "› 1. Yes, proceed (y) / 2. …(p) / 3. No, …(esc)" +
  //   "Press enter to confirm or esc to cancel". 커서(›)가 **1번(승인)에 놓인 채로** 뜨므로 Enter=승인, Esc=거부다.
  //   중단도 Esc("esc to interrupt" — busy 판정과 같은 문구).
  //  ⚠ 한 글자 단축키(y/p)도 실제로 먹지만 쓰지 않는다 — 화면이 보낼 수 있는 키를 Enter·Esc 둘로 묶어 둔 것이
  //   이 통로의 계약이고(send-keys.ts CHAT_KEYS), 'p'(= 앞으로 안 물어봄)는 사람이 직접 고를 일이지 화면이 대신 누를 것이 아니다.
  answer: (action) => (action === "approve" ? "Enter" : "Escape"),
  // 실측 2026-08-18(box-yoon-355e7d10): 업데이트·신뢰 대화상자는 메뉴 꼬리가 공통("Press enter to continue"),
  // 작업 중엔 "• Working (2s • esc to interrupt)", 준비되면 컴포저 캐럿(›)이 placeholder 와 함께 뜬다.
  // ⚠ busy 중에도 컴포저(›)가 그려져 있다 — 판정 순서(dialog→busy→ready)가 곧 안전장치다.
  //  ⚠ **훅 검토 대화상자는 우리가 대신 눌러 줄 수 없다** (2026-09-24 조사): codex 는 훅 신뢰를
  //   `config.toml` 의 `[hooks.state."<source>:<event>:<i>:<j>"] trusted_hash` 에 적는데, **그 해시 규격이 공개돼
  //   있지 않고 TUI 말고는 쓰는 경로가 없다**(업스트림 openai/codex #47283 «only the terminal TUI writes
  //   trusted_hash» · #21615 «설치기가 신뢰를 요청할 supported 한 길을 달라» · #46210). 그래서 킷이 훅을 심을 때
  //   신뢰까지 같이 적어 둘 수가 없다. 화면에서 «Trust all» 을 대신 누르는 것도 안 한다 — 그 한 번이 **레포에
  //   딸려온 훅**(<repo>/.codex/hooks.json)까지 함께 신뢰하고, 그게 이 대화상자가 막으려는 바로 그 일이다.
  //   지금 할 수 있는 것은 이 화면을 **대화상자로 정확히 알아보는 것**뿐이다(사람이 답할 때까지 글자를 안 넣는다).
  //  ★ 실측 보강 2026-09-24(codex 0.153.4, tmux 100x30 — 부팅부터 승인까지 직접 띄워 재었다):
  //   · 승인 대화상자 = "Would you like to run the following command?" + 번호 메뉴 + "Press enter to confirm or esc to cancel"
  //   · 훅 검토 대화상자 = "Hooks need review"(+ "Press t to trust all; enter to review hooks; esc to close")
  //   그래서 대화상자 꼬리를 "continue" 하나로 보지 않고 confirm·cancel·close 까지 본다 — 종전 정규식은 승인 화면을
  //   dialog 로 못 봐서, 답을 기다리는 화면에 아웃박스가 글자를 넣을 수 있었다.
  screen: (tail) => {
    const s = tail.join("\n");
    //  ★ **번호 메뉴가 곧 대화상자다.** 문구는 판마다 바뀌지만(0.153.4 «Do you trust the contents…» →
    //   0.157.0 «Trust this folder?») 커서가 번호 앞에 서는 모양은 남는다. 컴포저는 번호 없이 `› ` 뿐이라 갈린다.
    //   종전엔 꼬리 문구만 봤고, 0.157.0 의 신뢰 창("enter continue · esc back")이 그 목록에 없어 **ready 로 읽혔다**
    //   — 그 화면에 첫 지시를 넣으면 대화상자가 삼킨다(실측 2026-09-25).
    //  #5332 — 단 **맨 아래 커서 줄**이 번호일 때만이다. 인라인 화면(--no-alt-screen)은 지난 사람 말도 `› …` 로 그려 꼬리에
    //   남긴다(실측 0.157.1·0.166.0) — «1. 이거 해 줘» 로 시작한 말이 꼬리에 있으면 종전 정규식은 대화상자로 읽어 아웃박스를
    //   세웠다(클로드의 #853 과 같은 함정). 대화상자가 떠 있으면 입력칸 대신 그 메뉴가 맨 아래 커서 줄이다.
    if (numberedCursorLast(tail)) return "dialog";
    if (/press (enter|t) to (continue|confirm|review|trust)|esc to (cancel|close|go back)|enter continue|Would you like to run|Trust this folder|Hooks need review/i.test(s)) return "dialog";
    if (/esc to interrupt/i.test(s)) return "busy";
    if (/^\s*›/m.test(s)) return "ready";
    return null;   // 부팅·로그인 등 미실측 화면 — 보수적으로 기다린다
  },
  //  #4502 — 턴이 돈다 = 컴포저 위 상태줄 «• Working (2s • esc to interrupt)». screen 의 busy(문구가 어디 있든)보다 **좁게** 본다:
  //   그 판정은 입력을 잠깐 미룰 뿐이지만 이건 파란 점·마지막 작업 시각·회수 보호를 준다. 대화 본문이 그 문구를 인용해도
  //   («• 화면의 «esc to interrupt» 표시로 …») 괄호 안 경과 시간 모양까지는 안 맞는다(격리 리뷰 재현). 맨 아래 몇 줄만(screen-run.ts).
  //   대화상자는 먼저 걸러진다(phase.readScreen). 백그라운드 표시는 미실측.
  run: (tail) => (tail.slice(-RUN_FROM_SCREEN_LINES).some((l) => CODEX_WORKING.test(l)) ? "turn" : null),
  //  #4135 — 웹 터미널이 쓰는 화면 사실. **claude 와 셋 다 다르다**(실측 2026-09-24):
  //   · appMouse=false — 인라인에서도 쓸 수 있는 코덱스에 클로드 전용 입력 편집을 적용하지 않는다.
  //     전체 화면에서 켜지는 마우스 보고는 브라우저가 세션 화면을 보고 판단한다(#6276).
  //   · choiceNeedsEnter=true — 선택지 위에서 '1' 만 보내면 커서조차 안 움직인다. Enter 까지 가야 골라진다
  //     (claude 와 반대다 — 폰 키 줄이 이 값을 보고 Enter 를 붙인다).
  //   · pastePlaceholder=true — #5332 실측(0.157.1·0.166.0): 1000자 넘는 붙여넣기는 «[Pasted Content N chars]» 로 접힌다
  //     (종전 false 는 짧은 여러 줄만 본 값이었다 — 긴 첫 지시를 자동 전송하면 «안 들어갔다» 로 보고 다시 붙였다).
  //     짧은 붙여넣기는 그대로 펼쳐진다 — 화면은 본문 대조와 표식을 둘 다 본다.
  //   · copySelectionKey=ctrl-insert — 코덱스 0.172 는 선택한 글을 복사하고 tmux 를 통해 OSC 52 를 보낸다.
  //     구 브라우저의 Ctrl+C 변환은 끈다. 코덱스에서 선택 없이 Ctrl+C 를 누르면 입력이나 세션을 중단한다.
  //   · pasteBurst=true — #5332 실측(0.157.1·0.166.0, tmux 한 묶음으로 두 번 쓰기): 글 뒤에 CR 이 같은 읽힘에 붙으면 제출이
  //     아니라 **줄바꿈**이 된다(붙여넣기 뭉치 판정). 1500자 맨 글은 0.157.1 에서 1024자 «[Pasted Content 1024 chars]» 로
  //     잘려 접혔다. 괄호 표지로 감싼 글은 한 줄이든 여러 줄이든 그대로 들어가고 뒤따르는 CR 은 곧바로 제출됐다.
  //   · permModes=false — 클로드의 Shift+Tab 권한 모드가 없다(폰 «모드» 단추를 감춘다).
  //   · startDialogRe — 부팅 길목에 대화상자가 **셋**이다: 폴더 신뢰 · 훅 검토 · 업데이트 알림. 셋 다 "Press enter to …"
  //     꼬리를 달고 번호 메뉴('› 1. …')를 쓴다. 이 위에서 Enter 를 치면 그 Enter 를 대화상자가 먹는다.
  term: {
    appMouse: false, choiceNeedsEnter: true, pastePlaceholder: true,
    copyBridge: false, copySelectionKey: "ctrl-insert", pasteBurst: true, permModes: false,
    //  #6787 — 묻는 창이면 번호 메뉴나 그 꼬리 문구가, 아니면 번호 없는 컴포저(`› `)가 맨 아래에 선다(근거 = 위 screen 의 실측 화면들).
    ask: {
      open: /^\s*›\s*\d+[.)]\s|press (enter|t) to (continue|confirm|review|trust)|esc to (cancel|close|go back)|enter continue|Would you like to run|Trust this folder|Hooks need review/im,
      none: /^\s*›(?!\s*\d+[.)])/im,
    },
    //  #6999 — 실측(0.180.0 · 2026-12-29, 모델 요청에만 401 을 주는 가짜 서버). 오류 칸(■) 하나로 남고 턴이 끝난다:
    //   직접 한 로그인 «Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.»
    //   빌려 쓰는 로그인 «unexpected status 401 Unauthorized: Your authentication token has been invalidated. Please try signing in again., url: …»
    //  로그인이 아예 없으면 꺼지지 않고 시작 화면 대신 로그인 고르기를 띄운다(이어 열어도 같다 — 너비 44 · 60 · 100 · 150 실측).
    loginLost: { error: /\bsign(?:ing)? in again\b|\b401 Unauthorized\b/i, menu: /^[\s>]*1\. Sign in with ChatGPT$/i },
    //  판마다 문구가 바뀌므로(0.153.4 → 0.157.0 에서 신뢰 창이 통째로 다시 쓰였다) **번호 메뉴**를 첫 줄에 둔다.
    startDialogRe: /›\s*\d+[.)]\s|Do you trust the contents|Trust this folder|Folder access|Hooks need review|Update available|Press enter to (continue|confirm)|enter continue/i,
  },
  //  #6302 — 대화 파일 폴더는 작업 폴더가 아니라 **날짜 칸**(`sessions/Y/M/D`)이다. 실측(2026-12-15 이 맥 — 그날 칸 44벌):
  //   다른 프로젝트 세션 · 승인 검토(source.subagent=guardian) · 보조 에이전트(forked_from_id — 부모 대화를 통째로 복사해 시작한다) ·
  //   codex exec 작업이 함께 있다. 비격리 박스는 CODEX_HOME 을 주지 않아(profiles.ts) **구성원 모두가 같은 칸**을 쓴다.
  //   그래서 이름으로 대화 id 는 읽되, 형제를 «이 세션의 것» 으로 보지 않는다(perCwd=false) — 사슬은 기록된 대화만 잇는다.
  siblings: { idOf: codexRolloutConvId, perCwd: false },
};
