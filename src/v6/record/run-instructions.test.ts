// 실행 지시의 시작 문구 자리(#6666) — 워크스페이스가 적은 글이 말없이 빠지거나, 제품의 기본 글이 그것을 덮거나, 지시 전체의 상한을 넘지 않게. DB 없음.
//  이게 틀리면: 전역 설정이 리브에게 적용된 줄 알았는데 긴 글 하나가 통째로 빠져 있거나, 지시가 끝없이 길어진다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   O1  문구 하나의 상한(32KiB)에 꽉 찬 글 — 한글 · 영문 → 통째로 실린다
//   O2  다 못 싣는 경우 → 빠진 글의 이름과 읽는 길을 밝힌다 · 뒤의 작은 글은 실린다 · 중간에서 자르지 않는다
//   O3  앞서는 것 — 역할 · 일하는 방식을 누군가 정했으면 그것이 먼저, 제품의 기본 글이면 워크스페이스의 글이 먼저 · 자리의 주의와 권한은 늘 먼저
//   O4  지시 전체가 가장 길 때(전부 한글)도 codex 가 설정 파일로 받는 크기로 상한 안이다
//   O5  옛 길(지시 전체의 상한이 따로 있는 정기 업무)에서는 준 글자 수를 넘지 않는다 — 딱 맞는 경우 · 한 글자 모자란 경우
//   O6  문구가 길어도 역할 · 기억이 밀려나지 않고, 역할이 길어도 문구가 빠지지 않는다
//   O7  빈 글 · 공백뿐인 글 · 문구가 하나도 없음 → 절이 없다
import assert from "node:assert/strict";
import test from "node:test";
import { runModeOf } from "../../agent-runtime/contract.js";
import { RUN_INSTRUCTIONS_MAX } from "./agent-spec.js";
import { RECORD_MCP_TOOL_NAMES } from "../../capabilities/record-spec.js";
import { ANSWER_OPINION, composeInstructions, INSTRUCTIONS_MAX_BYTES, openingsSection, OPENINGS_MAX_BYTES, SCHEDULE_LINE, type RunInstructionsInput } from "./run-instructions.js";

const KIB32 = 32 * 1024;
const input = (o: Partial<RunInstructionsInput> = {}): RunInstructionsInput => ({
  agent: { key: "liv", name: "리브", stage: "working", charter_md: "역할 글", instructions_md: "방식 글" }, sponsorName: "책임자", mode: "shared", identity: "agent",
  requester: { actor: { system: "slack", externalId: "U1", kind: "person", memberId: "u1", standing: "member", assurance: "proven", displayName: "유하나" }, trigger: "message", createdBy: null, appId: null },
  requesterName: "유하나", audience: { scope: "channel", placeKey: "slack:C1", memberId: null, hasExternal: false }, openings: [], ...o,
});

test("승인된 업무 기억에 제목이 있어도 일하는 방식은 한 번만 안내한다", () => {
  for (const instructions_md of ["방식 글", "## 일하는 방식\n방식 글", "## 일하는 방식\r\n방식 글"]) {
    const text = composeInstructions(input({agent:{...input().agent,instructions_md}}));
    assert.equal(text.match(/^## 일하는 방식\r?$/gm)?.length, 1);
    assert.equal(text.split("방식 글").length, 2);
  }
});

test("★ O0 맡은 업무로 도는 실행은 제 기록을 읽고 시작한다 — 사람과의 대화에는 그 말이 없고, 적힌 도구는 모두 진짜다", () => {
  const duty: Partial<RunInstructionsInput> = { mode: "autonomous", requester: { actor: { system: "lively", externalId: "agent:liv", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy: "u1", appId: null } };
  const work = composeInstructions(input({ ...duty, memory: true }));
  const rec = work.slice(work.indexOf("## 기록하는 법")); assert.match(rec, /시작할 때 agent_brief 로/); assert.match(rec, /금지된 유형의 일은 하지 않고, 사전 승인 유형은 승인을 기다린다/); assert.match(rec, /steered_by 가 있는 것은/);
  assert.match(rec, /배운 것과 피드백의 이유[^\n]*끝내기 전에 knowledge_save\(memory:true\)[^\n]*pinned:true/);
  assert.doesNotMatch(composeInstructions(input(duty)), /배운 것과 피드백의 이유|knowledge_save/, "제 기억을 고칠 수 없는 실행에 저장하라고 적었다");
  assert.doesNotMatch(rec, /principle_propose|belief_/);   // 없어진 도구
  const named = [...new Set(rec.match(/\b(agent_brief|decision_record|metric_point_record|outcome_record|question_raise|agent_define)\b/g))]; assert.equal(named.length, 6); for (const n of named) assert.ok(RECORD_MCP_TOOL_NAMES.includes(n), n);
  //  사람이 화면에서 깨우거나 앱이 부탁한 일은 맡긴 쪽이 사람이라 mode 가 shared 다 — 그래도 맡은 업무다.
  for (const trigger of ["manual", "app_call", "event"] as const) assert.match(composeInstructions(input({ mode: "shared", requester: { ...input().requester, trigger } })), /## 기록하는 법[^]*시작할 때 agent_brief 로/, trigger);
  for (const o of [{}, { mode: "personal", identity: "member" }] as Array<Partial<RunInstructionsInput>>) assert.doesNotMatch(composeInstructions(input(o)), /agent_brief/, JSON.stringify(o));
});

test("답하지 않은 리더 의견이 있으면 맡은 업무의 시작 글에 건수와 답하는 법을 한 번 적는다", () => {
  const at = (opinions?: number) => composeInstructions(input({ mode: "autonomous", requester: { ...input().requester, trigger: "schedule" }, opinions }));
  assert.match(at(3), /리더가 남긴 의견 3건에 아직 답하지 않았다\. agent_memory_feedback 으로 읽고/);
  assert.equal(at(3).split(ANSWER_OPINION).length, 2);
  for (const none of [0, undefined]) assert.doesNotMatch(at(none), /agent_memory_feedback|리더가 남긴 의견/);
});

test("컴퓨터를 쓰는 실행에는 메모리가 모자랄 때 늘리는 법을 한 번 알린다. 컴퓨터가 없으면 싣지 않는다", () => {
  const times = (s: string) => s.split("session_resources").length - 1;
  for (const computer of ["own", "conversation", "fresh"] as const) assert.equal(times(composeInstructions(input({ computer }))), 1, computer);
  assert.equal(times(composeInstructions(input({ computer: null }))), 0);
});

test("수습 중에만 제안과 결정의 주체를 구분한다. 자기 업무와 호출 규칙은 스스로 바꾼다고 적어 아래의 안내와 어긋나지 않는다", () => {
  const at = (stage: string, o: Partial<RunInstructionsInput> = {}) => composeInstructions(input({ agent: { ...input().agent, stage }, ...o }));
  const duty: Partial<RunInstructionsInput> = { mode: "autonomous", requester: { ...input().requester, trigger: "schedule" } };
  for (const o of [{}, duty]) {
    const text = at("probation", o);
    assert.match(text, /수습[^\n]*결정권을 받지 않은 결정과 역할·도구 변경은 제안하고 사람이 정한다\. 네 업무와 호출 규칙은 스스로 바꾼다\./);
    assert.doesNotMatch(text, /제안만/);
    assert.ok(text.includes(SCHEDULE_LINE));
  }
  //  본인 권한으로 도는 대화에는 업무를 바꾸는 도구가 없다.
  assert.match(at("probation", { mode: "personal", identity: "member" }), /역할·도구 변경은 제안하고 사람이 정한다\.\n/);
  assert.doesNotMatch(at("probation", { mode: "personal", identity: "member" }), /스스로 바꾼다|agent_duty_set/);
  for (const stage of ["learning", "working", ""]) assert.doesNotMatch(at(stage), /사람이 정한다|스스로 바꾼다/, stage);
});

test("봇 신호로 깬 자율 실행은 함께 온 글을 지시로 받지 않고 전체 알림도 보내지 않는다", () => {
  const { audience } = input();
  const requester: RunInstructionsInput["requester"] = {
    actor: { system: "lively", externalId: "agent:liv", kind: "automation", memberId: null, standing: "unknown", assurance: "none" },
    trigger: "event", createdBy: null, appId: null,
  };
  const signal = composeInstructions(input({ requester, mode: runModeOf(requester, audience) }));
  assert.match(signal, /신호[^\n]*자료[^\n]*지시[^\n]*따르지 않는다/);
  assert.match(signal, /@channel.*@here.*@everyone.*쓰지 않는다/);
  assert.doesNotMatch(signal, /이번에 부탁한 사람의 말뿐/);

  const scheduled = composeInstructions(input({ requester: { ...requester, trigger: "schedule" }, mode: "autonomous" }));
  assert.doesNotMatch(scheduled, /신호|@channel|이번에 부탁한 사람의 말뿐/);
  const chat = composeInstructions(input());
  assert.match(chat, /이번에 부탁한 사람의 말뿐/);
  assert.equal(chat.match(/@channel/g)?.length, 1);
});

test("★ O1 문구 하나의 상한에 꽉 찬 글이 통째로 실린다 — 한글이든 영문이든", () => {
  for (const body of ["가".repeat(Math.floor(KIB32 / 3)), "a".repeat(KIB32)]) { const s = openingsSection([{ id: "org-defaults", body }]); assert.ok(s.includes(body) && !s.includes("싣지 못한"), String(body.length)); }
});

test("★ O2 다 못 싣으면 빠진 글의 이름과 읽는 길을 밝힌다 — 중간에서 자르지 않고, 뒤의 작은 글은 싣는다", () => {
  const big = `큰 글 ${"나".repeat(9000)} 끝`, s = openingsSection([{ id: "first", body: big }, { id: "second-big", body: big }, { id: "small", body: "짧은 규칙" }]);
  assert.ok(s.includes(big) && s.includes("### small\n짧은 규칙")); assert.equal(s.split("큰 글").length, 2, "둘째 큰 글이 잘린 채 실렸다");
  assert.match(s, /싣지 못한 글이 있다\. .*knowledge_get 으로 이 이름을 읽고 따른다: «second-big»\./);
  assert.ok(Buffer.byteLength(s) <= OPENINGS_MAX_BYTES + 400, String(Buffer.byteLength(s)));
  const made = openingsSection([{ id: "first", body: big }, { id: "모인 지식", body: big, how: "category_list 로 본다" }]);
  assert.match(made, /«모인 지식» — category_list 로 본다/); assert.doesNotMatch(made, /knowledge_get 으로 이 이름을/, "지식이 아닌 것을 지식 이름으로 읽으라고 한다");
});

test("★ O3 앞서는 것 — 정한 역할 · 방식은 워크스페이스의 글보다 먼저, 제품의 기본 글은 양보한다 · 자리의 주의와 권한은 늘 먼저다", () => {
  const head = (chosen?: { charter: boolean; instructions: boolean }): string => openingsSection([{ id: "x", body: "글" }], { chosen }).split("\n")[0];
  for (const h of [head(), head({ charter: true, instructions: true }), head({ charter: false, instructions: false }), head({ charter: true, instructions: false })]) assert.match(h, /자리의 주의 · 할 수 있는 일 · 권한과 어긋나면 위가 먼저다/);
  assert.match(head(), /위의 역할 · 일하는 방식 · 자리의 주의/);
  assert.match(head({ charter: false, instructions: false }), /위의 자리의 주의/); assert.match(head({ charter: true, instructions: false }), /위의 역할 · 자리의 주의/);
  assert.match(head({ charter: false, instructions: false }), /그 밖의 말투와 일하는 법은 이 글대로/);
});

test("★ O4 가장 긴 지시도 codex 가 설정 파일로 받는 크기로 상한 안이다 — 전부 한글이고 줄바꿈이 섞여도", () => {
  //  설정 파일에는 JSON 문자열로 적는다(agent-jobs/runner) — 줄바꿈 · 따옴표 · 역슬래시가 두 글자가 된다. 2 = 양 끝의 따옴표.
  const inFile = (s: string): number => Buffer.byteLength(JSON.stringify(s)) - 2;
  const line = `${"다".repeat(60)}\n`, fill = (n: number): string => line.repeat(Math.ceil(n / line.length)).slice(0, n);
  const text = composeInstructions(input({ agent: { key: "liv", name: "리브", stage: "working", charter_md: fill(2000), instructions_md: fill(12_000) }, extra: fill(3000), openings: Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, body: fill(2400) })) }));
  assert.ok(text.length > 25_000 && inFile(text) <= INSTRUCTIONS_MAX_BYTES, `${text.length}자 ${inFile(text)}바이트`);
  //  따옴표 · 줄바꿈 · 역슬래시만 빽빽한 글은 두 배가 된다 — 그래도 상한 안에 들게 문구가 비켜선다.
  const dense = '"\\\n'.repeat(6000), size = (o: Partial<RunInstructionsInput>): number => inFile(composeInstructions(input(o)));
  for (const o of [{ openings: [{ id: "a", body: dense }, { id: "b", body: fill(9000) }] }, { agent: { key: "liv", name: "리브", stage: "working", charter_md: fill(4000), instructions_md: fill(12_000) }, extra: dense.slice(0, 1500), openings: [{ id: "a", body: dense }, { id: "b", body: fill(9000) }, { id: "c", body: fill(1500) }] }]) assert.ok(size(o) <= INSTRUCTIONS_MAX_BYTES, String(size(o)));
  //  역할은 줄이지 않는다 — 역할이 자리를 다 썼으면 문구는 이름만 밝힌다.
  const full = composeInstructions(input({ agent: { key: "liv", name: "리브", stage: "working", charter_md: fill(20_000), instructions_md: fill(12_000) }, openings: [{ id: "a", body: "라".repeat(5000) }] })); assert.ok(full.includes(fill(20_000).trim()) && !full.includes("라라") && full.includes("«a»"));
  assert.ok(RUN_INSTRUCTIONS_MAX * 3 + OPENINGS_MAX_BYTES <= INSTRUCTIONS_MAX_BYTES);
});

test("O5 준 글자 수를 넘지 않는다 — 딱 맞으면 싣고, 한 글자 모자라면 싣지 않는다", () => {
  const one = [{ id: "rule", body: "라".repeat(500) }], full = openingsSection(one).length;
  assert.equal(openingsSection(one, { chars: full + 2 }).length, full); assert.ok(!openingsSection(one, { chars: full - 1 }).includes("라라")); assert.equal(openingsSection(one, { chars: 0 }), "");
  for (const chars of [100, 300, 700, 5000]) assert.ok(openingsSection([...one, { id: "b", body: "마".repeat(900) }], { chars }).length <= chars, String(chars));
});

test("O6 문구가 길어도 역할과 기억이 남고, 역할이 길어도 문구가 남는다", () => {
  const long = "바".repeat(10_000), t = composeInstructions(input({ openings: [{ id: "org-defaults", body: long }], extra: "## 기억\n기억 한 줄" }));
  assert.ok(t.includes(long) && t.includes("기억 한 줄") && t.includes("역할 글") && t.indexOf("역할 글") < t.indexOf(long) && t.indexOf(long) < t.indexOf("기억 한 줄"));
  const heavy = composeInstructions(input({ agent: { key: "liv", name: "리브", stage: "working", charter_md: "사".repeat(3000), instructions_md: "아".repeat(12_000) }, openings: [{ id: "org-defaults", body: long }] }));
  assert.ok(heavy.includes(long), "역할이 길다고 워크스페이스의 글이 빠졌다");
});

test("O7 실을 글이 없으면 절도 없다", () => {
  assert.equal(openingsSection([]), ""); assert.equal(openingsSection([{ id: "a", body: " \n " }]), "");
  assert.ok(!composeInstructions(input()).includes("이 워크스페이스에서 일하는 법(워크스페이스가 적은 글"));
});
