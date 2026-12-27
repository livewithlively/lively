// 「자동 실행」 최근 다섯 줄 — 두 기계(수집 · 증류)가 다 서게 (#5159, 원준 2026-10-31).
//  증류가 늘 앞을 차지해 수집기 줄이 사라지던 것. 줄 수는 늘리지 않고, 없는 쪽의 최신 바뀐 실행이 다른 쪽의 가장 오래된 줄 자리를 받는다.
import test from "node:test";
import assert from "node:assert/strict";
import { bothKinds, runError, runNotes } from "./auto-runs.js";

const r = (kind: "c" | "d", h: number) => ({ kind, started_at: `2026-10-31T${String(h).padStart(2, "0")}:00:00Z` });
const show = (xs: Array<{ kind: string; started_at: string }>) => xs.map((x) => x.kind + Number(x.started_at.slice(11, 13))).join(" ");

test("증류만 다섯이면 가장 오래된 증류 자리를 최신 수집이 받는다", () => {
  assert.equal(show(bothKinds([r("d", 9), r("d", 8), r("d", 7), r("d", 6), r("d", 5), r("c", 4), r("d", 3), r("c", 2)], 5)), "d9 d8 d7 d6 c4");
});
test("반대쪽도 같다", () => {
  assert.equal(show(bothKinds([r("c", 9), r("c", 8), r("c", 7), r("c", 6), r("c", 5), r("d", 1)], 5)), "c9 c8 c7 c6 d1");
});
test("자리가 남으면 빼지 않는다 · 한쪽만 있으면 그대로 · 비면 빈 것", () => {
  assert.equal(show(bothKinds([r("d", 9), r("c", 8), r("d", 7)], 5)), "d9 c8 d7");
  assert.equal(show(bothKinds([r("d", 9), r("d", 8), r("d", 7), r("d", 6), r("d", 5), r("d", 4)], 5)), "d9 d8 d7 d6 d5");
  assert.equal(show(bothKinds([], 5)), "");
});
test("이미 둘 다 있으면 앞 다섯 그대로", () => {
  assert.equal(show(bothKinds([r("d", 9), r("c", 8), r("d", 7), r("d", 6), r("d", 5), r("c", 4)], 5)), "d9 c8 d7 d6 d5");
});

// #6111 증류 실행 기록 합 — 날짜별 · 레인(증류기)별. 기록 없는 배치도 배치 수 · 걸린 시간엔 들어가고 measured 로 구분한다.
import { usageRollup } from "./auto-runs.js";
import type { RunMetrics } from "../../node/run-metrics.js";

const met = (o: Partial<RunMetrics>): RunMetrics => ({
  v: 1, harness: "claude", totals_from: "result", model: "claude-sonnet-5-5", input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0,
  cache_read_tokens: 0, thinking_tokens: null, cost_usd: 0, duration_ms: null, api_ms: null, turns: 0, api_calls: 0, tool_calls: 0, tool_errors: 0, tools: {}, ...o,
});
const run = (id: number, machine: string, at: string, dur: number | null) =>
  ({ id, machine_id: machine, name: machine === "src:1" ? "슬랙" : "올린 파일", lane: "source" as const, started_at: at, duration_sec: dur });
const dayUtc = (iso: string): string => iso.slice(0, 10);

test("R1 · R3 · R6 — 날짜별 · 레인별 합, 레인별 도구 이름 합, 정렬(날짜 오름차순 · 레인 배치 수 내림차순)", () => {
  const rows = [
    run(1, "src:1", "2026-12-11T01:00:00Z", 100), run(2, "src:1", "2026-12-11T02:00:00Z", 50),
    run(3, "src:2", "2026-12-10T05:00:00Z", 30), run(4, "src:1", "2026-12-10T06:00:00Z", 10),
  ];
  const metrics = new Map<number, RunMetrics>([
    [1, met({ input_tokens: 5, output_tokens: 700, cache_creation_tokens: 30000, cache_read_tokens: 70000, cost_usd: 0.2, api_calls: 3, turns: 5, tool_calls: 2, tool_errors: 1,
      tools: { "mcp__lively__knowledge_save": { calls: 1, errors: 1, result_chars: 900 }, Read: { calls: 1, errors: 0, result_chars: 50 } } })],
    [2, met({ input_tokens: 1, output_tokens: 300, cache_read_tokens: 10000, cost_usd: 0.05, api_calls: 2, turns: 2, tool_calls: 1,
      tools: { "mcp__lively__knowledge_save": { calls: 1, errors: 0, result_chars: 400 } } })],
    [3, met({ output_tokens: 10, cost_usd: 0.01, api_calls: 1, tool_calls: 0 })],
    [4, met({ output_tokens: 1, cost_usd: 0.001, api_calls: 1 })],
  ]);
  const u = usageRollup(rows, metrics, dayUtc);
  assert.deepEqual(u.by_day.map((d) => d.day), ["2026-12-10", "2026-12-11"]);
  const d11 = u.by_day[1]!;
  assert.deepEqual([d11.runs, d11.measured, d11.input, d11.output, d11.cache_write, d11.cache_read, d11.api_calls, d11.turns, d11.tool_calls, d11.tool_errors, d11.duration_sec],
    [2, 2, 6, 1000, 30000, 80000, 5, 7, 3, 1, 150]);
  assert.equal(d11.cost_usd, 0.25);
  assert.deepEqual(u.by_lane.map((l) => [l.machine_id, l.runs]), [["src:1", 3], ["src:2", 1]], "R6 레인은 배치 수 내림차순");
  const slack = u.by_lane[0]!;
  assert.equal(slack.name, "슬랙");
  assert.deepEqual(slack.tools["mcp__lively__knowledge_save"], { calls: 2, errors: 1, result_chars: 1300 }, "R3 이름별 합");
  assert.deepEqual(slack.tools.Read, { calls: 1, errors: 0, result_chars: 50 });
  assert.deepEqual(Object.keys(slack.tools), ["mcp__lively__knowledge_save", "Read"], "도구는 호출 수 내림차순");
});

test("R2 — 기록 없는 배치는 배치 수 · 걸린 시간엔 들어가고 measured · 토큰엔 안 들어간다", () => {
  const u = usageRollup([run(1, "src:1", "2026-12-11T01:00:00Z", 40), run(2, "src:1", "2026-12-11T02:00:00Z", null)],
    new Map([[1, met({ output_tokens: 9, cost_usd: 0.1 })]]), dayUtc);
  const d = u.by_day[0]!;
  assert.deepEqual([d.runs, d.measured, d.output, d.duration_sec], [2, 1, 9, 40], "끝나지 않은 배치의 시간은 0");
  assert.deepEqual([u.by_lane[0]!.runs, u.by_lane[0]!.measured], [2, 1]);
  assert.deepEqual(u.by_lane[0]!.tools, {});
});

test("R4 · R5 — 비용은 넷째 자리 반올림 · 빈 입력은 빈 배열 둘 · 날짜는 주어진 시간대 함수로 가른다", () => {
  const u = usageRollup([run(1, "src:1", "2026-12-10T16:30:00Z", 1)], new Map([[1, met({ cost_usd: 0.123456 })]]),
    (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)));
  assert.equal(u.by_day[0]!.cost_usd, 0.1235);
  assert.equal(u.by_day[0]!.day, "2026-12-11", "UTC 16:30 은 서울로 다음 날");
  assert.deepEqual(usageRollup([], new Map(), dayUtc), { by_day: [], by_lane: [] });
});

test("E12(#6110 후속) — 레인별 합에는 오류 글(error_samples)을 합치지 않는다 · 합계 칸만(상세 한 건에서만 본다)", () => {
  const u = usageRollup([run(1, "src:1", "2026-12-11T01:00:00Z", 10), run(2, "src:1", "2026-12-11T02:00:00Z", 10)], new Map([
    [1, met({ tool_calls: 1, tool_errors: 1, tools: { "mcp__lively__knowledge_save": { calls: 1, errors: 1, result_chars: 455, error_samples: ["증류 배치에서는 전체 교체 안 됨"] } } })],
    [2, met({ tool_calls: 1, tool_errors: 1, tools: { "mcp__lively__knowledge_save": { calls: 1, errors: 1, result_chars: 40, error_samples: ["body_md 가 필요합니다"] } } })],
  ]), dayUtc);
  assert.deepEqual(u.by_lane[0]!.tools["mcp__lively__knowledge_save"], { calls: 2, errors: 2, result_chars: 495 });
});

test("배치가 남긴 말 — 글만, 40줄까지, 한 줄은 5천 자까지 · 모양이 다르면 빈 목록", () => {
  assert.deepEqual(runNotes(["넘김 1건: 잡담", "", "  ", 3, null, { a: 1 }, "뺀 말"]), ["넘김 1건: 잡담", "뺀 말"]);
  for (const v of [null, undefined, "글", { 0: "x" }, 7]) assert.deepEqual(runNotes(v), []);
  const many = runNotes([...Array(60)].map(() => "가".repeat(6000))); assert.deepEqual([many.length, many[0].length], [40, 5000]);
});

test("실패한 배치의 사정 — 한도는 한도라고 말하고, 요약의 글은 싣지 않는다", () => {
  const limit = "AI 계정의 사용 한도가 다 찼습니다. 풀리면 이어서 돕니다";
  assert.equal(runError("failed", "exit 1 (exit-code)", "You've hit your weekly limit · resets Dec 25, 9pm (UTC)"), limit);
  assert.equal(runError("failed", "exit 1 — Reading prompt from stdin...", "You've hit your usage limit. Visit … or try again at Dec 27th, 2026 5:26 AM."), limit);
  assert.equal(runError("failed", "대기 시간 초과(10분)", "읽은 자료의 내용"), "대기 시간 초과(10분)");
  assert.equal(runError("failed", null, null), "실패"); assert.equal(runError("failed", "가".repeat(400), null)!.length, 300);
  assert.deepEqual([runError("done", null, "You've hit your weekly limit"), runError("canceled", "x", null)], [null, "중지됨"]);
});
