// 끝난 요청이 실제로 쓴 모델과 토큰을 대화 원문에서 세는 규칙. 원문에서 확인되는 값만 적고 나머지는 비운다.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { WrittenTalk } from "../terminal/model-use-observer.js";
import { countTurn, factsOf, readTurn, type Asked, type CountedTurn } from "./turn-usage.js";
import { printOf } from "./dispatched-turn.js";
import { runnerMeasurements } from "./execution-evidence.js";

const T = Date.parse("2026-12-31T01:00:00Z"), at = (sec: number) => new Date(T + sec * 1000).toISOString();
const lines = (...rows: object[]) => rows.map(r => JSON.stringify(r) + "\n").join("");
const asked = (sec: number, o: Partial<Asked> = {}): Asked => ({ ref: null, told: null, at: T + sec * 1000, ...o });
const query = (harness: string, sec: number, o: Partial<CountedTurn> = {}): CountedTurn =>
  ({ ...asked(sec, o), harness, first: true, since: T + sec * 1000, others: [], keyOf: t => "번호 " + t, talk: "대화", ...o });
const count = (rows: object[], q: CountedTurn, whole = true) => countTurn(factsOf(lines(...rows), q.harness), q, whole).use;

const said = (sec: number, content: unknown, o = {}) => ({ type: "user", timestamp: at(sec), message: { role: "user", content }, ...o });
const answer = (sec: number, id: string, input: number, output: number, o: { model?: string; stop?: string | null; side?: boolean } = {}) => ({
  type: "assistant", timestamp: at(sec), ...(o.side ? { isSidechain: true } : {}), message: { id, role: "assistant", model: o.model ?? "claude-opus-5-6",
    content: [{ type: "text", text: "비공개 답" }], stop_reason: o.stop === undefined ? "end_turn" : o.stop,
    usage: { input_tokens: input, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 4_000, output_tokens: output } } });

test("클로드는 그 요청의 답만 메시지마다 한 번씩 더한다", () => {
  const rows = [
    said(-300, "앞 요청"), answer(-290, "앞", 1_000, 1_000, { model: "claude-haiku-5-5" }),
    said(-1, "이 요청"), answer(5, "가", 3, 40), answer(6, "가", 3, 40), answer(7, "가", 3, 40),
    said(8, [{ type: "tool_result", tool_use_id: "t", content: "결과" }]), answer(9, "하위", 500, 500, { side: true }),
    answer(12, "나", 5, 200, { model: "claude-sonnet-5-6" }), answer(13, "오류", 0, 0, { model: "<synthetic>" }),
    said(14, "<local-command-stdout>Set model to opus</local-command-stdout>"),
    said(59, "다음 요청"), answer(65, "다음", 7_000, 7_000, { model: "claude-haiku-5-5" }),
  ];
  assert.deepEqual(count(rows, query("claude", 0, { others: [asked(-299), asked(60)] })), { reportedModel: "claude-sonnet-5-6", tokensIn: 8, tokensOut: 240 });
  // 다음 요청이 접수됐지만 아직 원문에 없으면 끝까지가 이 요청이다.
  assert.equal(count(rows.slice(0, -2), query("claude", 0, { others: [asked(60)] })).tokensOut, 240);
});

test("답이 끝나기 전에 적은 출력은 도중 값이라 비운다. 입력은 이미 정해진 값이다", () => {
  const rows = [said(-1, "멈출 요청"), answer(3, "가", 3, 40), answer(9, "나", 4, 1, { stop: null })];
  assert.deepEqual(count(rows, query("claude", 0)), { reportedModel: "claude-opus-5-6", tokensIn: 7 });
  assert.deepEqual(count([said(-1, "답 없이 멈춤")], query("claude", 0)), {}, "답이 없으면 0으로 적지 않는다");
});

test("받은 때와 맞는 말이 없으면 토큰을 비우고, 뒤에 받은 요청이 없을 때만 마지막 모델을 적는다", () => {
  const rows = [said(-200, "시계가 다른 컴퓨터의 요청"), answer(5, "가", 3, 40)];
  assert.deepEqual(count(rows, query("claude", 0)), { reportedModel: "claude-opus-5-6" });
  assert.deepEqual(count(rows, query("claude", 0, { others: [asked(60)] })), {});
});

test("말이 적히지 않은 요청은 바로 뒤에 받은 요청의 말로 세지 않는다", () => {
  const text = "[라이블리 자동 확인] 이어서 해 주세요.", rows = [said(-100, "앞 요청"), answer(-90, "가", 3, 40), said(9, text), answer(12, "나", 5, 60)];
  for (const next of [asked(10), asked(-50, { ref: "번호 own.1", told: printOf(text) })])
    assert.deepEqual(count(rows, query("claude", 0, { others: [asked(-99), next] })).tokensOut, undefined);
  assert.equal(count(rows, query("claude", 10, { others: [asked(0)] })).tokensOut, 60, "그 말을 한 요청은 그대로 센다");
  const own = { ref: "번호 own.1", told: printOf(text) };
  assert.equal(count(rows, query("claude", 0, { ...own, others: [asked(8, { ...own, ref: "번호 own.2" })] })).tokensOut, undefined, "같은 글을 나중에 받은 요청이 있다");
  assert.equal(count(rows, query("claude", 8, { ...own, others: [asked(0, { ...own, ref: "번호 own.0" })] })).tokensOut, 60);
});

test("받은 때와 가까운 다른 줄을 먼저 읽어도 앞에 있는 그 요청의 말까지 읽는다", () => {
  const rows = [said(-1, "이 요청"), answer(3, "가", 3, 40), said(8, "<local-command-stdout>결과</local-command-stdout>"), answer(12, "나", 5, 60)];
  const tail = countTurn(factsOf(lines(...rows.slice(2)), "claude"), query("claude", 0), false);
  assert.deepEqual([tail.done, tail.use], [false, { reportedModel: "claude-opus-5-6" }]);
  assert.deepEqual(countTurn(factsOf(lines(...rows), "claude"), query("claude", 0), false), { done: true, use: { reportedModel: "claude-opus-5-6", tokensIn: 8, tokensOut: 100 } });
});

test("서버가 넣은 글과 예약문은 보낸 때가 아니라 지문과 번호로 찾는다", () => {
  const id = "schedule.00000000-0000-4000-8000-000000000001", text = "[라이블리 자동 확인] 이어서 해 주세요.";
  const own = [said(-1, "사람의 요청"), answer(3, "가", 3, 40), said(400, text), answer(405, "나", 5, 60)];
  assert.deepEqual(count(own, query("claude", 0, { ref: "번호 own.1", told: printOf(text) })), { reportedModel: "claude-opus-5-6", tokensIn: 5, tokensOut: 60 });
  assert.deepEqual(count(own, query("claude", 0, { others: [asked(1, { ref: "번호 own.1", told: printOf(text) })] })).tokensOut, 40, "사람의 요청은 그 글 앞까지다");
  const planned = [said(-1, "사람의 요청"), answer(3, "가", 3, 40), said(400, `[예약 요청 ${id}]\n\n예약한 일`), answer(405, "나", 5, 70)];
  assert.equal(count(planned, query("claude", 0, { ref: "번호 " + id })).tokensOut, 70);
  assert.equal(count(planned.slice(0, 2), query("claude", 0, { ref: "번호 " + id })).tokensOut, undefined, "받은 자국이 없으면 가까운 다른 말로 세지 않는다");
});

test("도중에 옮긴 요청은 구간마다 제 때에 적힌 답만 세고, 합치면 빠지거나 겹치지 않는다", () => {
  const rows = [said(-100, "옮길 요청"), answer(-90, "가", 3, 40, { model: "claude-haiku-5-5" }), said(5, "[라이블리] 이어서 해 주세요."), answer(20, "나", 5, 60),
    said(59, "다음 요청"), answer(65, "다음", 7_000, 7_000)];
  const others = [asked(60)], first = query("claude", -100, { until: T, others }), second = query("claude", 0, { at: T - 100_000, first: false, others });
  assert.deepEqual(count(rows, first), { reportedModel: "claude-haiku-5-5", tokensIn: 3, tokensOut: 40 });
  assert.deepEqual(count(rows, second), { reportedModel: "claude-opus-5-6", tokensIn: 5, tokensOut: 60 });
  assert.deepEqual(count(rows, { ...second, until: T + 10_000 }), {}, "두 번 옮긴 사이에 답이 없으면 비운다");
  assert.deepEqual(count(rows.slice(0, 2), second), {}, "옮긴 뒤 답이 없으면 앞 구간의 것을 적지 않는다");
  const tail = countTurn(factsOf(lines(...rows.slice(3)), "claude"), second, false);
  assert.deepEqual([tail.done, tail.use.tokensIn], [false, undefined], "옮긴 때까지 읽기 전에는 앞을 더 읽는다");
  assert.deepEqual(countTurn(factsOf(lines(...rows.slice(1)), "claude"), second, false), { done: true, use: { reportedModel: "claude-opus-5-6", tokensIn: 5, tokensOut: 60 } });
  assert.deepEqual(count(rows.slice(1), { ...first, at: T - 500_000 }), { reportedModel: "claude-haiku-5-5" }, "요청한 말을 찾지 못한 앞 구간에 옮긴 뒤의 모델을 적지 않는다");
});

const ref = (turn: string) => "번호 " + createHash("sha256").update(JSON.stringify(["codex", "대화", turn])).digest("hex");
const row = (sec: number, type: string, payload: object) => ({ timestamp: at(sec), type, payload });
const meta = (o = {}) => row(-900, "session_meta", { id: "대화", ...o });
const begin = (sec: number, turn_id: string) => row(sec, "event_msg", { type: "task_started", turn_id });
const context = (sec: number, turn_id: string, model = "gpt-6.3-astra") => row(sec, "turn_context", { turn_id, model, effort: "high" });
const total = (sec: number, input: number, cached: number, output: number) => row(sec, "event_msg", { type: "token_count", rate_limits: {},
  info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 10, output_tokens: output, reasoning_output_tokens: 1 }, last_token_usage: {} } });
const heard = (sec: number, text: string) => row(sec, "response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] });

test("코덱스는 그 턴이 끝난 누적값에서 턴을 받기 전 누적값을 뺀다", () => {
  const rows = [meta(), begin(-500, "앞"), context(-499, "앞", "gpt-5"), total(-400, 1_010, 800, 90),
    begin(0, "이"), context(1, "이"), total(9, 3_010, 2_500, 100), row(10, "event_msg", { type: "token_count", info: null }), context(11, "이"), total(20, 6_010, 5_300, 190),
    begin(60, "다음"), context(61, "다음", "gpt-5"), total(70, 90_010, 5_300, 9_000)];
  assert.deepEqual(count(rows, query("codex", 0, { ref: ref("이") })), { reportedModel: "gpt-6.3-astra", tokensIn: 500, tokensOut: 100 });
  const early = countTurn(factsOf(lines(...rows.slice(4)), "codex"), query("codex", 0, { ref: ref("이") }), false);
  assert.deepEqual([early.done, early.use], [false, { reportedModel: "gpt-6.3-astra" }], "앞 누적값을 읽기 전에는 앞을 더 읽는다");
  const midway = countTurn(factsOf(lines(...rows.slice(6)), "codex"), query("codex", 0, { ref: ref("이") }), false);
  assert.deepEqual([midway.done, midway.use], [false, { reportedModel: "gpt-6.3-astra" }], "턴 도중에 다시 적은 설정 줄을 시작으로 보지 않는다");
  assert.deepEqual(count(rows, query("codex", 0, { ref: ref("없는 턴"), others: [asked(60)] })), {});
});

test("코덱스의 첫 턴은 0부터 세고, 시작값을 모르면 비운다", () => {
  const turn = [begin(0, "이"), context(1, "이"), total(9, 3_010, 2_500, 100)], q = query("codex", 0, { ref: ref("이") }), model = { reportedModel: "gpt-6.3-astra" };
  assert.deepEqual(count([meta(), ...turn], q), { ...model, tokensIn: 500, tokensOut: 100 });
  assert.deepEqual(count([meta({ forked_from_id: "다른 대화" }), ...turn], q), model, "갈라져 나온 대화");
  assert.deepEqual(count([meta(), begin(-50, "앞"), ...turn], q), model, "앞 턴이 값을 남기지 않았다");
  assert.deepEqual(count([meta(), total(-50, 9_010, 100, 5_000), ...turn], q), model, "누적값이 줄었다");
  assert.deepEqual(count([meta(), begin(0, "이"), context(1, "이")], q), model, "이 턴이 값을 남기지 않았다");
});

test("옮긴 코덱스 요청은 옮길 때의 누적값으로 구간을 나눈다", () => {
  const rows = [meta(), begin(-100, "이"), context(-99, "이", "gpt-5"), total(-50, 1_010, 800, 90), begin(5, "잇는 턴"), context(6, "잇는 턴"), total(9, 3_010, 2_500, 100),
    begin(60, "다음"), context(61, "다음"), total(70, 90_010, 5_300, 9_000)];
  const others = [asked(60, { ref: ref("다음") })], second = query("codex", 0, { at: T - 100_000, first: false, ref: ref("이"), others });
  assert.deepEqual(count(rows, query("codex", -100, { ref: ref("이"), until: T, others })), { reportedModel: "gpt-5", tokensIn: 200, tokensOut: 90 });
  assert.deepEqual(count(rows, second), { reportedModel: "gpt-6.3-astra", tokensIn: 300, tokensOut: 10 });
  assert.deepEqual(count([...rows.slice(0, 6), total(9, 510, 500, 5)], second), { reportedModel: "gpt-6.3-astra" }, "누적값이 줄었으면 비운다");
  assert.deepEqual(count([meta(), ...rows.slice(4, 7)], second), { reportedModel: "gpt-6.3-astra", tokensIn: 500, tokensOut: 100 }, "새로 연 대화로 옮겼으면 0부터다");
  assert.deepEqual(count(rows.slice(0, 4), second), {}, "옮긴 뒤에 한 일이 없다");
});

test("예약문이 연 코덱스 턴은 세고, 다른 요청이 연 턴에 끼어든 예약문은 비운다", () => {
  const id = "schedule.00000000-0000-4000-8000-000000000002", rows = [meta(), begin(300, "이"), heard(301, "안내"), context(301, "이"), heard(302, `[예약 요청 ${id}]\n\n예약한 일`), total(309, 3_010, 2_500, 100)];
  assert.deepEqual(count(rows, query("codex", 0, { ref: "번호 " + id })), { reportedModel: "gpt-6.3-astra", tokensIn: 500, tokensOut: 100 });
  assert.equal(count(rows, query("codex", 302, { ref: "번호 " + id, others: [asked(300, { ref: ref("이") })] })).tokensIn, undefined);
  assert.equal(count(rows, query("codex", 300, { ref: ref("이"), others: [asked(302, { ref: "번호 " + id })] })).tokensIn, 500, "먼저 받은 요청의 것이다");
});

test("긴 원문은 끝에서 그 요청을 받은 줄까지만 읽고, 상한을 넘게 긴 요청은 토큰을 비운다", async () => {
  const MB = 1024 * 1024, filler = (mb: number) => Array.from({ length: mb * 4 }, () => said(-600, [{ type: "tool_result", tool_use_id: "t", content: "x".repeat(MB / 4) }]));
  const open = (rows: object[]) => {
    const data = Buffer.from(lines(...rows)); let read = 0;
    const talk: WrittenTalk = { key: "대화", size: data.length, read: (fn) => fn({ read: async (a, b) => { read += b - a; return data.subarray(a, b); } }) };
    return { talk, bytes: () => read };
  };
  const huge = said(4, [{ type: "tool_result", tool_use_id: "t", content: "x".repeat(3 * MB) }]);
  const short = open([...filler(40), said(-1, "이 요청"), answer(3, "가", 3, 40), huge, answer(9, "나", 5, 60)]);
  assert.deepEqual(await readTurn(short.talk, query("claude", 0)), { reportedModel: "claude-opus-5-6", tokensIn: 8, tokensOut: 100 });
  assert.ok(short.bytes() < 12 * MB, `43MB 가운데 ${Math.round(short.bytes() / MB)}MB를 읽었다`);
  const long = open([...filler(4), said(-1, "이 요청"), answer(3, "가", 3, 40), ...filler(24).map(r => ({ ...r, timestamp: at(5) })), answer(9, "나", 5, 60)]);
  assert.deepEqual(await readTurn(long.talk, query("claude", 0)), { reportedModel: "claude-opus-5-6" });
  assert.ok(long.bytes() < 20 * MB, `${Math.round(long.bytes() / MB)}MB를 읽었다`);
  assert.deepEqual(await readTurn(open([]).talk, query("claude", 0)), {});
});

test("독립 실행의 코덱스 입력도 캐시를 뺀 값으로 적는다", () => {
  assert.deepEqual(runnerMeasurements({ usage: { input_tokens: 5_000, cached_input_tokens: 4_000, cache_write_input_tokens: 300, output_tokens: 7 } }), { tokensIn: 700, tokensOut: 7 });
  assert.deepEqual(runnerMeasurements({ usage: { input_tokens: 12, cache_read_input_tokens: 4_000, output_tokens: 7 } }), { tokensIn: 12, tokensOut: 7 });
  assert.deepEqual(runnerMeasurements({ usage: { input_tokens: 10, cached_input_tokens: 4_000, output_tokens: 7 } }), { tokensOut: 7 });
});
