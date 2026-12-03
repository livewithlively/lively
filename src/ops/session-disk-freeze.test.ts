import assert from "node:assert/strict";
import {
  parseIoSample, rankWriters, freezeExclusion, freezeAlertFor, sessionFreezeTick, resetSessionFreeze,
  parseRealUid, passwdName, type FreezeDeps, type ScopeInfo,
} from "./session-disk-freeze.js";

const G = 1024 ** 3;

// ── 표본 파싱 ──
{
  const m = parseIoSample("run-u10.scope 123 proc\nrun-u11.scope 456 io.stat\ngarbage line\n../system.slice 9 proc\n");
  assert.deepEqual([...m], [["run-u10.scope", 123], ["run-u11.scope", 456]], "모양이 아닌 줄 · scope 가 아닌 이름은 버린다");
  assert.equal(parseRealUid("Name:\tgrep\nUid:\t1007\t1007\t1007\t1007\n"), 1007);
  assert.equal(passwdName("root:x:0:0::/root:/bin/bash\nbox_lively1:x:1007:1007::/home/box_lively1:/bin/bash\n", 1007), "box_lively1");
  assert.equal(passwdName("root:x:0:0::/root:/bin/bash\n", 1007), null);
}

// ── 순위: 직전 표본 대비 쓴 양 ──
{
  const cur = new Map([["a.scope", 30 * G], ["b.scope", 5 * G], ["c.scope", 2 * G]]);
  assert.deepEqual(rankWriters(null, cur, G), [], "직전 표본이 없으면 «최근» 을 모른다 — 누적값만으로 고르지 않는다");
  const prev = new Map([["a.scope", 29 * G], ["b.scope", 1 * G]]);
  assert.deepEqual(rankWriters(prev, cur, G).map((c) => [c.unit, c.deltaBytes / G]), [["b.scope", 4], ["c.scope", 2], ["a.scope", 1]],
    "누적이 큰 세션이 아니라 이번 주기에 많이 쓴 세션이 먼저다 · 그 사이 생긴 scope 는 누적 전부가 이번 주기 쓰기다");
  assert.deepEqual(rankWriters(prev, cur, 3 * G).map((c) => c.unit), ["b.scope"], "바닥 아래는 후보가 아니다");
  assert.deepEqual(rankWriters(new Map([["a.scope", 40 * G]]), new Map([["a.scope", 30 * G]]), 1), [], "누적이 줄면(프로세스 종료) 0 으로 본다");
}

// ── 제외 규칙 ──
const info = (unit: string, over: Partial<ScopeInfo> = {}): ScopeInfo => ({ unit, pids: [100, 101], osUser: "box_lively1", frozen: false, ...over });
{
  const self = new Set([4242]);
  assert.equal(freezeExclusion(info("a.scope"), self), null);
  assert.match(freezeExclusion(info("a.scope", { pids: [4242, 5] }), self)!, /게이트웨이/, "게이트웨이 자신이 든 scope 는 멈추지 않는다");
  assert.match(freezeExclusion(info("a.scope", { osUser: "lively" }), self)!, /box_/, "세션 계정이 아니면(게이트웨이 · DB) 멈추지 않는다");
  assert.match(freezeExclusion(info("a.scope", { osUser: "broker_lively1" }), self)!, /box_/, "브로커는 세션이 아니다");
  assert.match(freezeExclusion(info("a.scope", { osUser: null }), self)!, /box_/, "계정을 모르면 멈추지 않는다");
  assert.match(freezeExclusion(info("a.scope", { frozen: true }), self)!, /이미/);
  assert.match(freezeExclusion(info("a.scope", { pids: [] }), self)!, /없음/);
}

// ── 경보 문구: 누구를 왜 멈췄는지 ──
{
  const a = freezeAlertFor({ unit: "run-u77.scope", deltaBytes: 35 * G }, info("run-u77.scope"), { sessionId: "box-lively1-ab12", taskId: 30965 }, 5 * 60_000, true);
  assert.equal(a.severity, "critical");
  assert.match(a.title, /box_lively1/);
  for (const want of [/5분/, /35\.0GB/, /box-lively1-ab12/, /#30965/, /kill run-u77\.scope/, /truncate/, /thaw run-u77\.scope/]) assert.match(a.text, want);
  assert.match(freezeAlertFor({ unit: "u.scope", deltaBytes: G }, info("u.scope"), { sessionId: null, taskId: null }, 300_000, true).text, /세션 \(못 찾음\) · 위탁 아님/);
  const failed = freezeAlertFor({ unit: "u.scope", deltaBytes: G }, info("u.scope"), { sessionId: "box-x-1", taskId: null }, 300_000, false);
  assert.match(failed.title, /못했습니다/, "못 멈췄으면 멈췄다고 말하지 않는다");
  assert.match(failed.text, /box-x-1/, "못 멈췄어도 누가 쓰는지는 알린다");
}

// ── 감시 주기 ──
interface Fake { deps: FreezeDeps; frozen: string[]; killed: string[]; samples: number; live: Set<string> | null }
function fake(samples: Map<string, number>[], infos: Record<string, Partial<ScopeInfo>> = {}, o: { enabled?: () => boolean; failFreeze?: boolean } = {}): Fake {
  const f: Fake = { frozen: [], killed: [], samples: 0, live: new Set(["box-x-1"]), deps: undefined as unknown as FreezeDeps };
  f.deps = {
    enabled: async () => (o.enabled ? o.enabled() : true),
    sample: async () => samples[f.samples++] ?? null,
    inspect: async (unit) => (f.killed.includes(unit) ? null : info(unit, { frozen: f.frozen.includes(unit), ...infos[unit] })),
    identify: async () => ({ sessionId: "box-x-1", taskId: 7 }),
    liveSessionIds: async () => f.live,
    freeze: async (unit) => { if (o.failFreeze) throw new Error("sudo: a password is required"); f.frozen.push(unit); },
    kill: async (unit) => { f.killed.push(unit); },
    selfPids: () => new Set([4242]),
    intervalMs: 300_000,
  };
  return f;
}
const S = (o: Record<string, number>) => new Map(Object.entries(o).map(([k, v]) => [k, v * G]));

// T1 — 위험 단계: 가장 많이 쓴 세션 하나만
{
  resetSessionFreeze();
  const f = fake([S({ "grep.scope": 1, "npm.scope": 1, "idle.scope": 1 }), S({ "grep.scope": 36, "npm.scope": 4, "idle.scope": 1 })]);
  assert.equal(await sessionFreezeTick("ok", f.deps), null, "첫 주기는 기준만 세운다");
  const a = await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.frozen, ["grep.scope"], "바닥을 넘은 세션이 둘이어도 한 주기에 하나만 — 가장 많이 쓴 것");
  assert.ok(a && /grep\.scope/.test(a.text) && a.detail.writeBytes === 35 * G);
}

// T2 — 위험 단계가 아니면 멈추지 않는다(표본은 뜬다)
{
  resetSessionFreeze();
  const f = fake([S({ "grep.scope": 1 }), S({ "grep.scope": 40 }), S({ "grep.scope": 80 })]);
  await sessionFreezeTick("ok", f.deps);
  assert.equal(await sessionFreezeTick("warn", f.deps), null, "경고 단계는 경보만 — 동결은 위험 단계의 일이다");
  assert.equal(f.frozen.length, 0);
  assert.equal(f.samples, 2, "경고 단계에서도 표본은 뜬다(다음 주기의 «직전» 이 된다)");
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.frozen, ["grep.scope"], "직전 표본이 경고 주기의 것이라 그 사이 쓴 40GB 로 판정한다");
}

// T3 — 첫 주기부터 위험이면 기준이 없어 멈추지 않는다
{
  resetSessionFreeze();
  const f = fake([S({ "grep.scope": 60 })]);
  assert.equal(await sessionFreezeTick("critical", f.deps), null);
  assert.equal(f.frozen.length, 0, "누적 60GB 가 최근 쓰기인지 오래된 것인지 모른다");
}

// T4 — 제외 대상은 건너뛰고 다음 후보
{
  resetSessionFreeze();
  const f = fake(
    [S({ "gw.scope": 0, "db.scope": 0, "done.scope": 0, "work.scope": 0 }), S({ "gw.scope": 50, "db.scope": 40, "done.scope": 30, "work.scope": 3 })],
    { "gw.scope": { pids: [4242] }, "db.scope": { osUser: "lxd" }, "done.scope": { frozen: true } },
  );
  await sessionFreezeTick("ok", f.deps);
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.frozen, ["work.scope"], "게이트웨이 · 세션 계정 아닌 것 · 이미 멈춘 것은 쓰기가 더 많아도 건너뛴다");
}

// T5 — 바닥 아래면 아무도 멈추지 않는다(디스크를 채운 게 세션이 아닐 때)
{
  resetSessionFreeze();
  const f = fake([S({ "a.scope": 1 }), S({ "a.scope": 1.5 })]);
  await sessionFreezeTick("ok", f.deps);
  assert.equal(await sessionFreezeTick("critical", f.deps), null);
  assert.equal(f.frozen.length, 0);
}

// T6 — 정책 끔: 표본도 안 뜨고 멈추지 않는다 · 다시 켜면 기준부터 새로
{
  resetSessionFreeze();
  let on = false;
  const f = fake([S({ "a.scope": 1 }), S({ "a.scope": 50 }), S({ "a.scope": 90 })], {}, { enabled: () => on });
  assert.equal(await sessionFreezeTick("critical", f.deps), null);
  assert.equal(f.samples, 0, "끄면 래퍼도 부르지 않는다");
  on = true;
  await sessionFreezeTick("critical", f.deps);
  assert.equal(f.frozen.length, 0, "켠 직후 첫 주기는 기준만 세운다");
  on = false;
  await sessionFreezeTick("critical", f.deps);
  on = true;
  await sessionFreezeTick("critical", f.deps);
  assert.equal(f.frozen.length, 0, "껐다 켜면 옛 표본으로 판정하지 않는다");
}

// T7 — 동결이 실패하면(래퍼 · sudoers 미설치) «못 멈췄다» 로 알린다
{
  resetSessionFreeze();
  const f = fake([S({ "a.scope": 0 }), S({ "a.scope": 50 })], {}, { failFreeze: true });
  await sessionFreezeTick("ok", f.deps);
  const a = await sessionFreezeTick("critical", f.deps);
  assert.ok(a && a.detail.frozen === false && /못했습니다/.test(a.title));
}

// T8 — 멈춘 세션이 끝나면(종료 · 위탁 시간초과) 동결된 채 남은 scope 를 SIGKILL 로 거둔다 · tmux 를 못 읽으면 거두지 않는다
{
  resetSessionFreeze();
  const f = fake([S({ "a.scope": 0 }), S({ "a.scope": 50 }), S({ "a.scope": 50 }), S({ "a.scope": 50 }), S({ "a.scope": 50 })]);
  await sessionFreezeTick("ok", f.deps);
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.frozen, ["a.scope"]);
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.killed, [], "세션이 살아 있으면 동결만 유지한다(사람이 볼 때까지)");
  f.live = null;
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.killed, [], "tmux 를 못 읽었으면 «세션이 끝났다» 로 읽지 않는다");
  f.live = new Set();
  await sessionFreezeTick("ok", f.deps);
  assert.deepEqual(f.killed, ["a.scope"], "세션이 사라졌는데 동결된 scope 가 남았으면 거둔다");
}

// T9 — 사람이 풀었으면(thaw) 장부에서 지우고 거두지 않는다
{
  resetSessionFreeze();
  const thawed = new Set<string>();
  const f = fake([S({ "a.scope": 0 }), S({ "a.scope": 50 }), S({ "a.scope": 50 })]);
  const inspect = f.deps.inspect;
  f.deps.inspect = async (u) => { const i = await inspect(u); return i && thawed.has(u) ? { ...i, frozen: false } : i; };
  await sessionFreezeTick("ok", f.deps);
  await sessionFreezeTick("critical", f.deps);
  thawed.add("a.scope");
  f.live = new Set();
  await sessionFreezeTick("ok", f.deps);
  assert.deepEqual(f.killed, [], "풀린 scope 는 사람이 다시 맡은 것이다");
}

// T10 — 정책을 끈 뒤에도 이미 얼린 scope 는 그 세션이 끝나면 거둔다(경보의 약속) · 끈 동안 새로 얼리거나 표본을 뜨지 않는다
{
  resetSessionFreeze();
  let on = true;
  const f = fake([S({ "a.scope": 0, "b.scope": 0 }), S({ "a.scope": 50, "b.scope": 0 }), S({ "a.scope": 50, "b.scope": 80 })], {}, { enabled: () => on });
  await sessionFreezeTick("ok", f.deps);
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.frozen, ["a.scope"]);
  on = false;
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.killed, [], "E1 세션이 살아 있으면 끈 뒤에도 동결만 유지한다");
  f.live = null;
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.killed, [], "E3 tmux 를 못 읽었으면 끈 뒤에도 거두지 않는다");
  f.live = new Set();
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.killed, ["a.scope"], "E2 정책을 끈 뒤 세션이 끝나도 얼린 scope 를 거둔다");
  assert.deepEqual(f.frozen, ["a.scope"], "E6 끈 동안 위험 단계여도 새로 얼리지 않는다");
  assert.equal(f.samples, 2, "E6 끈 동안 표본(래퍼 io)을 뜨지 않는다");
}

// T11 — 끈 정책에서 사람이 풀었으면 장부에서 지우고 거두지 않는다 · 얼린 것이 없으면 tmux · 래퍼를 전혀 부르지 않는다
{
  resetSessionFreeze();
  let on = true;
  const thawed = new Set<string>();
  const calls: string[] = [];
  const f = fake([S({ "a.scope": 0 }), S({ "a.scope": 50 })], {}, { enabled: () => on });
  const d = f.deps;
  f.deps = {
    ...d,
    liveSessionIds: async () => { calls.push("tmux"); return d.liveSessionIds(); },
    inspect: async (u) => { calls.push(`inspect ${u}`); const i = await d.inspect(u); return i && thawed.has(u) ? { ...i, frozen: false } : i; },
    kill: async (u) => { calls.push(`kill ${u}`); return d.kill(u); },
  };
  await sessionFreezeTick("ok", f.deps);
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(f.frozen, ["a.scope"]);
  calls.length = 0;
  on = false;
  thawed.add("a.scope");
  f.live = new Set();
  await sessionFreezeTick("ok", f.deps);
  assert.deepEqual(f.killed, [], "E5 풀린 scope 는 끈 정책에서도 사람이 다시 맡은 것이다");
  assert.ok(calls.includes("inspect a.scope"), "배선 — 끈 정책에서도 장부의 scope 를 실제로 들여다봤다");
  calls.length = 0;
  await sessionFreezeTick("critical", f.deps);
  assert.deepEqual(calls, [], "E4 장부가 비면 끈 정책에서 tmux · 래퍼를 부르지 않는다");
  assert.equal(f.samples, 2, "E4 끈 동안 표본을 뜨지 않는다");
}

console.log("session-disk-freeze ok");
