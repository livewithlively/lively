// 헤드리스 판 하나의 실행 기록(#6111) — 진행 스트림(stream.jsonl)에서 토큰 네 종류 · 비용 · 걸린 시간 · 모델 왕복 수 ·
//  도구 호출 수와 오류 수를 뽑는다. 판이 끝날 때 판의 본체(agent-jobs/work-runner)와 매니지드 샌드박스를 지켜보는 쪽
//  (agent-runtime/delegated.sandboxReport)이 부르고, 값은 org_task.result.metrics 로 남는다(자동 실행 기록 org_auto_runs 가 증류기별 · 날짜별로 합친다).
//
//  왜 여기서 재나: 증류 실행의 토큰은 어디에도 남지 않았다 — 판이 성공하면 샌드박스가 작업 폴더를 치우므로 스트림째 사라진다.
//   10-21 조사와 10-29 원인 규명이 둘 다 이 때문에 추정으로 끝났다. 스트림을 이미 끝까지 읽는 자리(결과 요약 추출)에서 같이 센다.
//
//  ⚠ 노드 번들 공용이다(DB·로거를 들이지 않는다). 던지지 않는다 — 기록 한 줄 때문에 판의 종결 처리가 깨지면 안 된다(tryRunMetrics).
//  ⚠ 원문을 싣지 않는다 — 도구 이름 · 수 · 결과 글자 수만. 도구 인자와 결과에는 자료 내용이 담긴다.
//   예외(#6110 후속): **오류 결과만** 첫 줄 앞 ERROR_SAMPLE_CHARS 자를 도구마다 서로 다른 것 ERROR_SAMPLES_PER_TOOL 개 ·
//   판 전체 ERROR_SAMPLES_MAX 개까지 남긴다(error_samples). 서버의 거절 · 검증 문구를 기록으로 확정하려는 것이다 — 성공한 판은
//   스트림이 지워져, 앞뒤 비교 때 저장 실패 1건이 거절이었는지를 결과 글자 수로 추정해야 했다. 셸 명령 오류는 출력에 자료가 섞여
//   글 대신 종료 코드만 남긴다(codex). 성공 결과 · 도구 인자는 여전히 싣지 않는다.
//
//  실측한 스트림 모양(2026-12-11):
//   · claude `-p --output-format stream-json --verbose` — 끝 줄 `{type:"result", usage, total_cost_usd, duration_ms, duration_api_ms,
//     num_turns, modelUsage}` 의 usage 가 판 전체 합계다(입력 · 캐시 쓰기 · 캐시 읽기가 메시지별 합과 정확히 같다 — 로컬 위탁 12건 대조).
//     메시지별 usage 의 출력 토큰은 스트리밍 도중 값이라 모자란다(예: 합 6 · 결과 747). 그래서 합계는 result 가 정본이고, result 줄이
//     없는 판(중간에 죽음)만 메시지 id 별 마지막 값을 더한다(totals_from:"messages" — 출력 토큰이 모자랄 수 있다는 표시).
//     모델 왕복 수 = assistant 메시지 id 의 개수(한 응답이 여러 줄로 쪼개져 오므로 id 로 센다 — num_turns 는 왕복 수가 아니다, #1289).
//   · codex `exec --json`(0.172.0) — `{type:"turn.completed", usage:{input_tokens, cached_input_tokens, cache_write_input_tokens,
//     output_tokens, reasoning_output_tokens}}` 가 턴마다 온다. input_tokens 는 캐시분을 포함한 총량이라(OpenAI 규약) 캐시 읽기 · 쓰기를
//     빼서 «캐시 아닌 입력» 으로 맞춘다. 도구 호출은 `item.completed` 의 mcp_tool_call(server · tool · status · error) ·
//     command_execution(exit_code · status) · file_change · web_search 다. 비용 · 왕복 수는 스트림에 없다(null).

export interface ToolTally {
  calls: number; errors: number; result_chars: number;
  /** 오류 결과의 첫 줄 앞부분(서로 다른 것만) — 오류 글이 있을 때만 칸이 있다. 상한은 머리말. */
  error_samples?: string[];
}

export interface RunMetrics {
  v: 1;
  harness: string;
  /** 합계를 어디서 얻었나 — result(하네스가 끝에 낸 합계 · 정본) · messages(result 줄이 없어 메시지별로 더함 · 출력 토큰이 모자랄 수 있다) · turns(codex 의 턴 끝 합) · null(토큰 기록 없음). */
  totals_from: "result" | "messages" | "turns" | null;
  /** 가장 많이 쓴 모델(값이 가장 큰 쪽). 모르면 null. */
  model: string | null;
  /** 하네스 판(claude 시작 줄의 claude_code_version). 모르면 null. */
  harness_version?: string | null;
  /** 판이 받은 도구 수 — 하네스 기본 도구 · MCP 도구(claude 시작 줄의 tools). 도구를 좁힌 변경(#6114)이 실제로 먹혔는지 여기서 본다. 모르면 칸이 없다. */
  tools_offered?: { builtin: number; mcp: number };
  /** 캐시 아닌 입력 토큰. */
  input_tokens: number | null;
  output_tokens: number | null;
  cache_creation_tokens: number | null;
  cache_read_tokens: number | null;
  /** 생각(추론) 출력 토큰 — 출력 토큰에 포함된 몫. 하네스가 따로 알려 줄 때만. */
  thinking_tokens: number | null;
  cost_usd: number | null;
  /** 하네스가 잰 판 전체 시간 · 그중 모델 API 를 기다린 시간(ms). */
  duration_ms: number | null;
  api_ms: number | null;
  /** 하네스의 턴 수(claude num_turns · codex 턴 수) — 왕복 수와 다르다. */
  turns: number | null;
  /** 모델 왕복(API 호출) 수 — claude 만 셀 수 있다. */
  api_calls: number | null;
  tool_calls: number;
  tool_errors: number;
  /** 도구 이름별 호출 · 오류 · 결과 글자 수. 이름 수는 TOOL_NAMES_MAX 까지(넘친 것은 OTHER_TOOLS 한 칸에 모은다). */
  tools: Record<string, ToolTally>;
  /** 하네스가 승인 거절로 막은 호출 수(claude permission_denials) — 0 이면 칸을 두지 않는다. */
  denied?: number;
}

export const TOOL_NAMES_MAX = 64;
export const OTHER_TOOLS = "(그 밖의 도구)";
export const ERROR_SAMPLE_CHARS = 200;
export const ERROR_SAMPLES_PER_TOOL = 2;
export const ERROR_SAMPLES_MAX = 12;
const NAME_MAX = 120;
const MODEL_MAX = 80;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const int = (v: unknown): number | null => { const n = num(v); return n == null ? null : Math.round(n); };
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const charsOf = (v: unknown): number => {
  if (v == null) return 0;
  if (typeof v === "string") return v.length;
  try { return JSON.stringify(v).length; } catch { return 0; }
};

/** 오류 결과에서 남길 한 줄 — 비지 않은 첫 줄을 앞뒤 공백 없이 ERROR_SAMPLE_CHARS 자까지. 글이 없으면 null(빈 문자열을 남기지 않는다). */
function errorLine(v: unknown): string | null {
  const parts: string[] = [];
  const take = (x: unknown): void => {
    if (typeof x === "string") { parts.push(x); return; }
    const o = rec(x);
    if (o && typeof o.text === "string") parts.push(o.text);          // claude 결과 블록 {type:"text", text}
    else if (o && typeof o.message === "string") parts.push(o.message); // codex 오류 {message}
  };
  if (Array.isArray(v)) v.forEach(take); else take(v);
  for (const line of parts.join("\n").split("\n")) {
    const t = line.trim();
    if (t) return t.slice(0, ERROR_SAMPLE_CHARS);
  }
  return null;
}

function eachEvent(jsonl: string, fn: (ev: Record<string, unknown>) => void): void {
  for (const line of String(jsonl ?? "").split("\n")) {
    const l = line.trim();
    if (!l || l[0] !== "{") continue;
    let ev: unknown;
    try { ev = JSON.parse(l); } catch { continue; }   // 부분 줄(쓰다 끊긴 끝 줄)·비JSON 은 건너뛴다
    const o = rec(ev);
    if (o) fn(o);
  }
}

/** 도구 이름별 집계 — 이름이 너무 많으면 넘친 것을 한 칸에 모은다(기록 크기 상한).
 *  Map 으로 모은 뒤 Object.fromEntries 로 바꾼다 — 도구 이름이 «__proto__» 같은 값이어도 평범한 칸이 된다(대입은 프로토타입을 바꾼다). */
function tallyTools(calls: Array<{ name: string; error: boolean; chars: number; sample?: string | null }>): Pick<RunMetrics, "tool_calls" | "tool_errors" | "tools"> {
  const tools = new Map<string, ToolTally>();
  let errors = 0, samples = 0;
  for (const c of calls) {
    let name = (c.name || "?").slice(0, NAME_MAX);
    if (!tools.has(name) && tools.size >= TOOL_NAMES_MAX) name = OTHER_TOOLS;
    let t = tools.get(name);
    if (!t) { t = { calls: 0, errors: 0, result_chars: 0 }; tools.set(name, t); }
    t.calls++;
    if (c.error) {
      t.errors++; errors++;
      const s = c.sample;
      if (s && samples < ERROR_SAMPLES_MAX && !(t.error_samples ?? []).includes(s) && (t.error_samples?.length ?? 0) < ERROR_SAMPLES_PER_TOOL) {
        (t.error_samples ??= []).push(s); samples++;
      }
    }
    t.result_chars += Math.max(0, Math.round(c.chars));
  }
  return { tool_calls: calls.length, tool_errors: errors, tools: Object.fromEntries(tools) };
}

function claudeMetrics(jsonl: string, harness: string): RunMetrics | null {
  let initModel: string | null = null;
  let version: string | null = null;
  let offered: { builtin: number; mcp: number } | null = null;
  let result: Record<string, unknown> | null = null;
  const msgUsage = new Map<string, Record<string, unknown> | null>();   // 메시지 id → 마지막 usage(같은 id 가 여러 줄로 온다)
  const uses = new Map<string, string>();                               // tool_use id → 도구 이름
  const results = new Map<string, { error: boolean; chars: number; sample: string | null }>(); // tool_use id → 결과
  let seen = false;
  eachEvent(jsonl, (ev) => {
    const type = ev.type;
    if (type === "system" && ev.subtype === "init") {
      seen = true;
      if (typeof ev.model === "string") initModel = ev.model;
      if (typeof ev.claude_code_version === "string" && ev.claude_code_version) version = ev.claude_code_version.slice(0, 40);
      if (Array.isArray(ev.tools)) {
        const names = ev.tools.filter((x): x is string => typeof x === "string");
        const mcp = names.filter((x) => x.startsWith("mcp__")).length;
        offered = { builtin: names.length - mcp, mcp };
      }
      return;
    }
    if (type === "result") { seen = true; result = ev; return; }
    const msg = rec(ev.message);
    if (type === "assistant" && msg) {
      seen = true;
      if (typeof msg.id === "string" && msg.id) msgUsage.set(msg.id, rec(msg.usage));
      for (const c of Array.isArray(msg.content) ? msg.content : []) {
        const b = rec(c);
        if (b?.type === "tool_use" && typeof b.id === "string") uses.set(b.id, typeof b.name === "string" ? b.name : "?");
      }
      return;
    }
    if (type === "user" && msg) {
      for (const c of Array.isArray(msg.content) ? msg.content : []) {
        const b = rec(c);
        if (b?.type === "tool_result" && typeof b.tool_use_id === "string") {
          const error = b.is_error === true;
          results.set(b.tool_use_id, { error, chars: charsOf(b.content), sample: error ? errorLine(b.content) : null });
        }
      }
    }
  });
  if (!seen) return null;

  const calls = [...uses].map(([id, name]) => ({ name, error: results.get(id)?.error === true, chars: results.get(id)?.chars ?? 0, sample: results.get(id)?.sample ?? null }));
  const r = result as Record<string, unknown> | null;
  const u = rec(r?.usage);
  let totals: RunMetrics["totals_from"] = null;
  let input: number | null = null, output: number | null = null, cw: number | null = null, cr: number | null = null;
  if (u) {
    totals = "result";
    input = int(u.input_tokens); output = int(u.output_tokens);
    cw = int(u.cache_creation_input_tokens); cr = int(u.cache_read_input_tokens);
  } else if (msgUsage.size) {
    totals = "messages";
    input = 0; output = 0; cw = 0; cr = 0;
    for (const mu of msgUsage.values()) {
      input += int(mu?.input_tokens) ?? 0; output += int(mu?.output_tokens) ?? 0;
      cw += int(mu?.cache_creation_input_tokens) ?? 0; cr += int(mu?.cache_read_input_tokens) ?? 0;
    }
  }
  //  모델 · 생각 토큰 — modelUsage(모델별 합계)에서. 값이 가장 큰 모델을 대표로 적는다(보조 모델이 섞일 수 있다).
  let model: string | null = initModel;
  let thinking: number | null = null;
  const mu = rec(r?.modelUsage);
  if (mu) {
    let best = -1;
    for (const [name, v] of Object.entries(mu)) {
      const m = rec(v);
      const weight = num(m?.costUSD) ?? num(m?.outputTokens) ?? 0;
      if (weight > best) { best = weight; model = name; }
      const th = int(m?.thinkingTokens);
      if (th != null) thinking = (thinking ?? 0) + th;
    }
  }
  const denials = Array.isArray(r?.permission_denials) ? (r!.permission_denials as unknown[]).length : 0;
  return {
    v: 1, harness, totals_from: totals, model: model ? model.slice(0, MODEL_MAX) : null,
    ...(version ? { harness_version: version } : {}),
    ...(offered ? { tools_offered: offered } : {}),
    input_tokens: input, output_tokens: output, cache_creation_tokens: cw, cache_read_tokens: cr, thinking_tokens: thinking,
    cost_usd: num(r?.total_cost_usd), duration_ms: int(r?.duration_ms), api_ms: int(r?.duration_api_ms), turns: int(r?.num_turns),
    api_calls: msgUsage.size ? msgUsage.size : null,
    ...tallyTools(calls),
    ...(denials ? { denied: denials } : {}),
  };
}

/** 도구가 아닌 항목 — 글 · 생각 · 할 일 목록 · 안내. 나머지는 우리가 모르는 종류라도 도구로 센다: 도구를 쓴 적이 없다고 판정한 위탁은 처음부터 다시 돌고, 썼으면 이어서 하라는 안내를 붙여 돈다(#6830). */
const CODEX_NOT_TOOLS = new Set(["agent_message", "reasoning", "todo_list", "error"]);

function codexMetrics(jsonl: string, harness: string): RunMetrics | null {
  let turns = 0, seen = false;
  let input = 0, output = 0, cw = 0, cr = 0, thinking = 0, usageSeen = false;
  const items = new Map<string, { name: string; error: boolean; chars: number; sample: string | null }>();   // item id → 마지막 상태
  eachEvent(jsonl, (ev) => {
    const type = ev.type;
    if (type === "thread.started" || type === "turn.started") { seen = true; return; }
    if (type === "turn.completed") {
      seen = true; turns++;
      const u = rec(ev.usage);
      if (!u) return;
      usageSeen = true;
      const total = int(u.input_tokens) ?? 0, cached = int(u.cached_input_tokens) ?? 0, wrote = int(u.cache_write_input_tokens) ?? 0;
      input += Math.max(0, total - cached - wrote); cr += cached; cw += wrote;
      output += int(u.output_tokens) ?? 0; thinking += int(u.reasoning_output_tokens) ?? 0;
      return;
    }
    //  시작한 것도 센다 — 오래 도는 명령 도중에 판이 끊기면 완료가 오지 않는다. 완료되면 같은 id 를 덮는다.
    if (type !== "item.completed" && type !== "item.started" && type !== "item.updated") return;
    const it = rec(ev.item);
    if (!it || typeof it.type !== "string" || CODEX_NOT_TOOLS.has(it.type)) return;
    seen = true;
    const id = typeof it.id === "string" ? it.id : `#${items.size}`;
    if (it.type === "mcp_tool_call") {
      const name = `mcp__${String(it.server ?? "?")}__${String(it.tool ?? "?")}`;
      const error = it.status === "failed" || it.error != null;
      items.set(id, { name, error, chars: charsOf(it.result ?? it.error), sample: error ? errorLine(it.error) : null });
    } else if (it.type === "command_execution") {
      const code = typeof it.exit_code === "number" ? it.exit_code : null;
      const error = it.status === "failed" || (code != null && code !== 0);
      //  셸 출력엔 자료 내용이 섞인다 — 오류여도 글은 남기지 않고 종료 코드만.
      items.set(id, { name: "shell", error, chars: charsOf(it.aggregated_output), sample: error ? (code != null ? `exit ${code}` : "failed") : null });
    } else {
      items.set(id, { name: it.type, error: it.status === "failed", chars: 0, sample: null });
    }
  });
  if (!seen) return null;
  return {
    v: 1, harness, totals_from: usageSeen ? "turns" : null, model: null,
    input_tokens: usageSeen ? input : null, output_tokens: usageSeen ? output : null,
    cache_creation_tokens: usageSeen ? cw : null, cache_read_tokens: usageSeen ? cr : null, thinking_tokens: usageSeen ? thinking : null,
    cost_usd: null, duration_ms: null, api_ms: null, turns: turns || null, api_calls: null,
    ...tallyTools([...items.values()]),
  };
}

/**
 * 진행 스트림 → 실행 기록. 알아볼 줄이 하나도 없으면 null(기록을 못 했다 — «0» 과 다르다).
 *  claude 와 같은 스트림 모양을 쓰는 하네스(grok · cursor)는 claude 규칙으로 읽고, codex 는 codex 규칙으로 읽는다.
 */
export function streamRunMetrics(jsonl: string, harness?: string | null): RunMetrics | null {
  const h = String(harness || "claude");
  return h === "codex" ? codexMetrics(jsonl, h) : claudeMetrics(jsonl, h);
}

/** 판 종결 처리에서 부른다 — 무엇이 와도 던지지 않는다(못 재면 null). model = 띄울 때 정한 모델 — 스트림에 모델을 적지 않는 하네스(codex)의 칸을 채운다. */
export function tryRunMetrics(jsonl: string, harness?: string | null, model?: string | null): RunMetrics | null {
  try { const m = streamRunMetrics(jsonl, harness); return m && model ? { ...m, model: m.model ?? model } : m; } catch { return null; }
}

/**
 * 밖에서 받은 실행 기록(원격 노드의 taskdone)을 알려진 칸만 남겨 다시 만든다 — 수는 0 이상의 유한수, 글자는 길이 상한,
 *  도구 칸은 TOOL_NAMES_MAX 까지. 모양이 아니면 null. 노드가 보낸 값이 그대로 DB 에 쌓이지 않게 한다.
 */
export function sanitizeRunMetrics(x: unknown): RunMetrics | null {
  const m = rec(x);
  if (!m || m.v !== 1) return null;
  const tools = new Map<string, ToolTally>();
  let samples = 0;
  for (const [k, v] of Object.entries(rec(m.tools) ?? {})) {
    if (tools.size > TOOL_NAMES_MAX) break;   // 이름 TOOL_NAMES_MAX 개 + 넘침 칸 하나까지(tallyTools 가 만드는 최대 모양)
    const t = rec(v);
    if (!t) continue;
    const tally: ToolTally = { calls: int(t.calls) ?? 0, errors: int(t.errors) ?? 0, result_chars: int(t.result_chars) ?? 0 };
    //  오류 글 표본 — 문자열만 · 앞뒤 공백 없이 상한 자수 · 빈 것 버림 · 서로 다른 것 도구당 상한 · 판 전체 상한. 남는 게 없으면 칸을 두지 않는다.
    const kept: string[] = [];
    for (const x of Array.isArray(t.error_samples) ? t.error_samples : []) {
      if (typeof x !== "string" || samples >= ERROR_SAMPLES_MAX || kept.length >= ERROR_SAMPLES_PER_TOOL) continue;
      const s = x.trim().slice(0, ERROR_SAMPLE_CHARS);
      if (s && !kept.includes(s)) { kept.push(s); samples++; }
    }
    if (kept.length) tally.error_samples = kept;
    tools.set(String(k).slice(0, NAME_MAX), tally);
  }
  const totals = m.totals_from === "result" || m.totals_from === "messages" || m.totals_from === "turns" ? m.totals_from : null;
  const denied = int(m.denied);
  const off = rec(m.tools_offered);
  const offered = off && int(off.builtin) != null && int(off.mcp) != null ? { builtin: int(off.builtin)!, mcp: int(off.mcp)! } : null;
  const version = typeof m.harness_version === "string" && m.harness_version ? m.harness_version.slice(0, 40) : null;
  return {
    v: 1, harness: String(m.harness ?? "").slice(0, 40) || "?", totals_from: totals,
    model: typeof m.model === "string" && m.model ? m.model.slice(0, MODEL_MAX) : null,
    ...(version ? { harness_version: version } : {}),
    ...(offered ? { tools_offered: offered } : {}),
    input_tokens: int(m.input_tokens), output_tokens: int(m.output_tokens),
    cache_creation_tokens: int(m.cache_creation_tokens), cache_read_tokens: int(m.cache_read_tokens), thinking_tokens: int(m.thinking_tokens),
    cost_usd: num(m.cost_usd), duration_ms: int(m.duration_ms), api_ms: int(m.api_ms), turns: int(m.turns), api_calls: int(m.api_calls),
    tool_calls: int(m.tool_calls) ?? 0, tool_errors: int(m.tool_errors) ?? 0, tools: Object.fromEntries(tools),
    ...(denied ? { denied } : {}),
  };
}
