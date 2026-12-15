import assert from "node:assert/strict";
import test from "node:test";
import { appliedModelUse, sendWithModelMemory } from "./model-use-observer.js";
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
