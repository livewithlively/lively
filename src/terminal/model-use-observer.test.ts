import assert from "node:assert/strict";
import test from "node:test";
import { appliedModelUse, carriedClaudeModel, sendWithModelMemory } from "./model-use-observer.js";
const now = Date.parse("2026-12-15T11:30:00Z");
const applied = (model = "gpt-6.2-sol", effort = "ultra", timestamp = new Date(now).toISOString()) => JSON.stringify({ type: "event_msg", timestamp, payload: { type: "thread_settings_applied", thread_settings: { model, reasoning_effort: effort } } });
const st = { id: "box-observer", owner: "alice", kind: "human", harness: "codex", flags: { "--model": "gpt-6-sol", "--effort": "medium" } };
const flags = { "--model": "gpt-6.2-sol", "--effort": "ultra" };
async function scene(o: { lines?: string[]; failure?: boolean; pending?: boolean; session?: typeof st; actor?: string }) {
  let reads = 0, pauses = 0, sent = 0;
  const saved: unknown[] = [], jobs: Promise<void>[] = [];
  const result = await sendWithModelMemory(o.actor ?? "alice", o.session ?? st, "", { model: flags["--model"], effort: flags["--effort"] }, flags,
    async () => { sent++; if (o.failure) throw new Error("create/switch failed"); return { failed: null, settled: !o.pending }; }, {
      now: () => now, polls: 5,
      read: async () => ({ cursor: { key: "conv", offset: ++reads }, lines: reads === 1 ? "" : (o.lines?.[reads - 2] ?? "") }),
      save: async (actor, session) => { saved.push({ actor, flags: session.flags }); },
      pause: async () => { pauses++; }, defer: (job) => jobs.push(job),
    }).catch((e) => e);
  await Promise.all(jobs);
  return { saved, reads, pauses, sent, result };
}
test("실제 적용 확인 뒤 성공 전환을 기억한다", async () => {
  const r = await scene({ lines: [applied()] });
  assert.equal(r.sent, 1); assert.equal(r.reads, 2);
  assert.deepEqual(r.saved, [{ actor: "alice", flags }]);
});
test("HTTP가 pending으로 돌아가도 늦은 적용을 기억한다", async () => {
  const r = await scene({ pending: true, lines: ["", "", applied()] });
  assert.equal(r.result.settled, false); assert.equal(r.pauses, 2); assert.equal(r.saved.length, 1);
});
test("전달 완료여도 적용 사실이 없으면 기억하지 않는다", async () => {
  const r = await scene({ lines: [JSON.stringify({ type: "user", timestamp: new Date(now).toISOString(), message: { content: "/model gpt-6.2-sol" } })] });
  assert.equal(r.saved.length, 0);
});
test("생성/전송 실패는 관측 작업을 시작하거나 저장하지 않는다", async () => {
  const r = await scene({ failure: true, lines: [applied()] });
  assert.match(r.result.message, /failed/); assert.equal(r.reads, 1); assert.equal(r.saved.length, 0);
});
test("오래된 적용 이벤트와 서브에이전트·다른 회원은 제외한다", async () => {
  assert.equal((await scene({ lines: [applied("gpt-6.2-sol", "ultra", "2026-12-14T00:00:00Z")] })).saved.length, 0);
  for (const kind of ["task", "managed", "app", "login", "collect"]) {
    const r = await scene({ session: { ...st, kind }, lines: [applied()] });
    assert.equal(r.reads, 0); assert.equal(r.saved.length, 0); assert.equal(r.sent, 1);
  }
  const r = await scene({ actor: "bob", lines: [applied()] });
  assert.equal(r.reads, 0); assert.equal(r.saved.length, 0);
});
test("Claude 실제 명령 결과(모델 별칭/강도)만 읽는다", async () => {
  const lines = JSON.stringify({ type: "user", timestamp: new Date(now).toISOString(), message: { content: "<local-command-stdout>Set model to Sonnet 5.5 and saved as your default for new sessions</local-command-stdout>" } }) + "\n" + JSON.stringify({ type: "user", timestamp: new Date(now).toISOString(), message: { content: "<local-command-stdout>Set effort level to low (saved as your default for new sessions): Quick</local-command-stdout>" } });
  assert.deepEqual(appliedModelUse(lines, "claude", now), { model: "Sonnet 5.5", effort: "low", at: now });
  const jobs: Promise<void>[] = [], saved: unknown[] = [];
  let reads = 0;
  await sendWithModelMemory("alice", { ...st, harness: "claude" }, "", { model: "sonnet", effort: "low" }, { "--model": "sonnet", "--effort": "low" }, async () => ({ failed: null }), {
    now: () => now, polls: 2, read: async () => ({ cursor: { key: "c", offset: ++reads }, lines: reads === 1 ? "" : lines }),
    save: async (_actor, s) => { saved.push(s.flags); }, pause: async () => {}, defer: (p) => jobs.push(p),
  });
  await Promise.all(jobs); assert.deepEqual(saved, [{ "--model": "sonnet", "--effort": "low" }]);
});
test("Codex 실제 turn_context.payload.effort도 전환 확인으로 쓴다", async () => {
  const line = JSON.stringify({ timestamp: new Date(now).toISOString(), type: "turn_context", payload: { turn_id: "t1", model: "gpt-6.2-sol", effort: "ultra" } });
  const r = await scene({ lines: [line] });
  assert.deepEqual(r.saved, [{ actor: "alice", flags }]);
});
test("강도만 요청했어도 관측한 실제 모델을 보존한다", async () => {
  const jobs: Promise<void>[] = [], saved: unknown[] = [];
  let reads = 0;
  await sendWithModelMemory('alice', st, '', { effort: 'low' }, { '--model': 'gpt-6-sol', '--effort': 'low' }, async () => ({ failed: null }), {
    now: () => now, polls: 2, read: async () => ({ cursor: { key: 'c', offset: ++reads }, lines: reads === 1 ? '' : applied('gpt-6-luna', 'low') }),
    save: async (_a, s) => { saved.push(s.flags); }, pause: async () => {}, defer: (p) => jobs.push(p),
  });
  await Promise.all(jobs);
  assert.deepEqual(saved, [{ '--model': 'gpt-6-luna', '--effort': 'low' }]);
});
test("옛 관측이 read를 기다리는 사이 새 요청이 성공하면 옛 값은 저장되지 않는다", async () => {
  let release!: (v: any) => void;
  let reads = 0;
  const jobs: Promise<void>[] = [], saved: string[] = [];
  const common = { now: () => now, polls: 2, pause: async () => {}, defer: (p: Promise<void>) => jobs.push(p), save: async (_a: string, s: any) => { saved.push(s.flags['--model']); } };
  await sendWithModelMemory('alice', st, '', { model: 'gpt-6-sol' }, st.flags, async () => ({ failed: null }), {
    ...common, read: async () => ++reads === 1 ? { cursor: { key: 'c', offset: 1 }, lines: '' } : new Promise((r) => { release = r; }),
  });
  let second = 0;
  await sendWithModelMemory('alice', st, '', { model: 'gpt-6.2-sol' }, flags, async () => ({ failed: null }), {
    ...common, read: async () => ({ cursor: { key: 'c', offset: ++second }, lines: second === 1 ? '' : applied() }),
  });
  await jobs[1];
  release({ cursor: { key: 'c', offset: 2 }, lines: applied('gpt-6-sol', 'medium') });
  await Promise.all(jobs);
  assert.deepEqual(saved, ['gpt-6.2-sol']);
});
test("Claude 모델만 바꿀 때도 baseline에서 관측한 실제 강도를 유지한다", async () => {
  const stdout = (content: string) => JSON.stringify({ type: 'user', timestamp: new Date(now).toISOString(), message: { content: '<local-command-stdout>' + content + '</local-command-stdout>' } });
  const jobs: Promise<void>[] = [], saved: unknown[] = [];
  let reads = 0;
  await sendWithModelMemory('alice', { ...st, harness: 'claude', flags: { '--model': 'opus', '--effort': 'high' } }, '', { model: 'sonnet' }, { '--model': 'sonnet', '--effort': 'high' }, async () => ({ failed: null }), {
    now: () => now, polls: 2, read: async () => ({ cursor: { key: 'c', offset: ++reads }, lines: reads === 1 ? stdout('Set model to Opus 5.5') + '\n' + stdout('Set effort level to low') : stdout('Set model to Sonnet 5.5') }),
    save: async (_a, s) => { saved.push(s.flags); }, pause: async () => {}, defer: (p) => jobs.push(p),
  });
  await Promise.all(jobs);
  assert.deepEqual(saved, [{ '--model': 'sonnet', '--effort': 'low' }]);
});

// ── #6782 옮긴 대화를 이어 열 모델 ──
const at = new Date(now).toISOString();
const said = (model: string, more = {}) => JSON.stringify({ type: "assistant", timestamp: at, message: { model, content: [{ type: "text", text: "네" }] }, ...more });
const ran = (out: string) => JSON.stringify({ type: "user", timestamp: at, message: { content: `<local-command-stdout>${out}</local-command-stdout>` } });
const typed = (text: string) => JSON.stringify({ type: "user", timestamp: at, message: { content: text } });
const carried = (...lines: string[]) => carriedClaudeModel(Buffer.from(lines.map((l) => l + "\n").join("")));
for (const [name, lines, want] of [
  ["마지막으로 답한 모델의 정확한 이름이다", [said("claude-opus-5-4"), said("claude-opus-5-5"), typed("고마워")], "claude-opus-5-5"],
  ["하위 에이전트와 하네스가 만든 줄은 세지 않는다", [said("claude-opus-5-5"), said("claude-haiku-5-5", { isSidechain: true }), said("<synthetic>")], "claude-opus-5-5"],
  ["답을 받은 뒤 모델을 바꿨으면 바꾼 별칭이다", [said("claude-opus-5-5"), ran("Set model to \u001b[1mSonnet 5.6\u001b[22m and saved as your default for new sessions")], "sonnet"],
  ["바꾼 모델로 답까지 받았으면 그 이름이다", [said("claude-opus-5-5"), ran("Set model to Sonnet 5.6"), said("claude-sonnet-5-6")], "claude-sonnet-5-6"],
  ["기본값으로 되돌렸으면 세션의 설정대로 뜬다", [said("claude-sonnet-5-6"), ran("Set model to Default (Opus 5.6)")], undefined],
  ["사람이 쓴 글은 증거가 아니다", [said("claude-opus-5-5"), typed("Set model to sonnet 이라고 나오던데")], "claude-opus-5-5"],
  ["다른 공급사의 이름은 쓰지 않는다", [said("us.anthropic.claude-opus-5-5-v1:0")], undefined],
  ["답한 적이 없으면 없다", [typed("안녕")], undefined],
  ["첫 줄이 유일한 답이어도 찾는다", [said("claude-opus-5-5")], "claude-opus-5-5"],
  ["답 뒤에 몇 MB 가 쌓여도 찾는다", [said("claude-opus-5-5"), ...Array.from({ length: 3 }, () => typed("가".repeat(400_000)))], "claude-opus-5-5"],
] as const) test(`옮긴 클로드 대화의 모델: ${name}`, () => assert.equal(carried(...lines), want));
test("옮긴 클로드 대화의 모델: 빈 원문 · 깨진 줄 · 줄바꿈 없는 끝을 견딘다", () => {
  assert.equal(carriedClaudeModel(Buffer.alloc(0)), undefined);
  assert.equal(carriedClaudeModel(Buffer.from(`\n${said("claude-opus-5-5")}\n{"type":"assistant","mess`)), "claude-opus-5-5");
});
