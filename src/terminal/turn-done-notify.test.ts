// «작업 끝» 알림 판정 (#5964) — turn-done-notify.ts 머리말의 표를 그대로 잰다. 시계·타이머는 손으로 돌린다.
//
//   N1 알림 축 단계 — idle+bg>0 · idle+앞으로 올 깨움 = busy · 지난 깨움·bg 모름 = idle
//   T1 보통 턴 — busy → idle(bg 0) → 가라앉힌 뒤 끝 한 번(prev busy · phase idle · 보고 시각)
//   T2 백그라운드 작업을 남긴 턴 끝 — 끝이 아니다 · 작업이 다 끝난 idle(같은 idle 재보고 — 전이 없음)이 끝
//   T3 가라앉히는 사이 다시 일했다(busy) · 물었다(waiting) — 끝을 버린다 · 묻는 건 바로 민다
//   H1 «이어 간다» 가 idle 뒤에 왔다 — 가라앉히던 끝을 버린다 · 이어 간 턴의 끝은 민다
//   H2 «이어 간다» 가 idle 앞에 왔다 — 곧 온 idle 하나를 버린다 · 그다음 idle 은 끝
//   H3 «이어 간다» 가 끝이 나간 뒤 왔다 — 다음 끝을 다시 민다 · 묵은 hold 는 저절로 사라진다
//   H4 막은 훅이 둘(«이어 간다» 두 번) — idle 앞뒤 어느 순서든 이어 간 턴의 끝(몇 초 뒤 · 말만)은 민다
//   W2 묻다가(waiting) · 게이트웨이가 막 켜져 모를 때 남은 작업을 두고 끝낸 턴도 상한을 건다
//   W1 남은 작업 상한 — 30분 넘게 그대로면 끝으로 민다 · 그 사이 움직이면 상한을 걷는다
//   C1 게이트웨이가 막 켜졌다 — 알림 축을 모르면 저장된 전이의 prev 를 쓴다 · 첫 보고가 idle 이면 끝이 아니다
//   L1 기억 상한 — 넘치면 가장 오래 안 본 세션을 타이머째 잊는다
//   E1 단계 없는 보고(활동 시각만)는 아무것도 안 한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTurnNotifier, notifyLevel, type TurnReport } from "./turn-done-notify.js";
import type { SessionPhaseChange } from "./phase.js";
import { isHelperLaunch } from "../sessions/connect-helper.js";

test("도우미 기록이 아직 없는 첫 알림은 생성 경로로 가르며 동명인 일반 세션은 남긴다", () => {
  const helper = { kind: "task", label: "연결 도우미", root_key: "personal", subpath: "liv" };
  assert.equal(isHelperLaunch(helper), true);
  for (const other of [{ kind: "human" }, { label: "다른 작업" }, { root_key: "shared" }, { subpath: "work" }]) {
    assert.equal(isHelperLaunch({ ...helper, ...other }), false);
  }
  assert.equal(isHelperLaunch(undefined), false);
});

function rig(o: { settleMs?: number; holdMs?: number; workMaxMs?: number; maxSessions?: number } = {}) {
  let t = 1_800_000_000_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const out: Array<SessionPhaseChange & { id: string }> = [];
  const n = makeTurnNotifier({
    ...o,
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id as number); },
  });
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      t = due[1].at; timers.delete(due[0]); due[1].fn();
    }
    t = end;
  };
  const sec = () => Math.floor(t / 1000);
  //  보고 하나 — raw 는 저장된 단계의 전이를 흉내 낸다(같은 단계면 null).
  let stored = new Map<string, string>();
  const rep = (id: string, phase: TurnReport["phase"], extra: Partial<TurnReport> = {}) => {
    const before = stored.get(id) ?? null;
    const raw = phase && before !== phase ? { prev: before as SessionPhaseChange["prev"], phase, at: sec() } : null;
    if (phase) stored.set(id, phase);
    n.report(id, { phase, bg: null, wake: null, at: sec(), raw, ...extra }, (c) => out.push({ id, ...c }));
  };
  const dones = () => out.filter((e) => e.prev === "busy" && e.phase === "idle");
  const waits = () => out.filter((e) => e.phase === "waiting" && e.prev !== "waiting");
  return { n, rep, advance, out, dones, waits, sec, timers, reset: () => { stored = new Map(); } };
}

test("[N1] 알림 축 단계 — 남은 작업·앞으로 올 깨움이 있는 idle 은 busy", () => {
  assert.equal(notifyLevel("idle", 1, null, 100), "busy");
  assert.equal(notifyLevel("idle", 0, 101, 100), "busy");
  assert.equal(notifyLevel("idle", 0, 100, 100), "idle", "지난 깨움은 남은 일이 아니다");
  assert.equal(notifyLevel("idle", null, null, 100), "idle", "bg 를 모르면 종전대로 끝");
  assert.equal(notifyLevel("busy", 0, null, 100), "busy");
  assert.equal(notifyLevel("waiting", 3, 999, 100), "waiting", "묻는 것은 그대로");
});

test("[T1] 보통 턴 — 가라앉힌 뒤 끝 한 번", () => {
  const r = rig();
  r.rep("s", "busy");
  r.rep("s", "idle", { bg: 0 });
  const at = r.sec();
  assert.equal(r.dones().length, 0, "가라앉히는 동안은 아직 안 민다");
  r.advance(5_999); assert.equal(r.dones().length, 0);
  r.advance(1);
  assert.deepEqual(r.dones().map((e) => [e.id, e.at]), [["s", at]], "보고 시각으로 한 번");
  r.rep("s", "idle", { bg: 0 }); r.advance(60_000);
  assert.equal(r.dones().length, 1, "같은 끝을 두 번 밀지 않는다");
});

test("[T2] 백그라운드 작업을 남긴 턴 끝은 끝이 아니다 — 작업이 다 끝난 idle 이 끝", () => {
  const r = rig();
  r.rep("s", "busy");
  r.rep("s", "idle", { bg: 2 }); r.advance(60_000);
  assert.equal(r.dones().length, 0, "작업 완료 알림이 AI 를 다시 깨울 것이다");
  r.rep("s", "idle", { bg: 1 }); r.advance(60_000);
  assert.equal(r.dones().length, 0);
  r.rep("s", "idle", { bg: 0 });   // 같은 idle 재보고 — 저장된 단계엔 전이가 없다
  r.advance(6_000);
  assert.equal(r.dones().length, 1, "남은 작업이 0 이 된 idle 이 끝");
  //  예약 깨움도 같다
  r.rep("s", "busy"); r.rep("s", "idle", { bg: 0, wake: r.sec() + 600 }); r.advance(60_000);
  assert.equal(r.dones().length, 1, "곧 다시 깨어날 턴 끝은 끝이 아니다");
  r.rep("s", "busy"); r.rep("s", "idle", { bg: 0, wake: 0 }); r.advance(6_000);
  assert.equal(r.dones().length, 2);
});

test("[T3] 가라앉히는 사이 다시 일하면 끝을 버린다 · 물으면 바로 민다", () => {
  const r = rig();
  r.rep("s", "busy"); r.rep("s", "idle", { bg: 0 });
  r.advance(2_000); r.rep("s", "busy");
  r.advance(60_000);
  assert.equal(r.dones().length, 0, "가라앉히는 사이 busy — 끝이 아니었다");
  r.rep("s", "idle", { bg: 0 }); r.advance(1_000); r.rep("s", "waiting");
  assert.equal(r.waits().length, 1, "묻는 것은 기다리지 않는다");
  r.advance(60_000);
  assert.equal(r.dones().length, 0, "물음이 끝을 이긴다");
});

test("[H1] «이어 간다» 가 idle 뒤에 왔다 — 그 idle 을 버리고, 이어 간 턴의 끝을 민다", () => {
  const r = rig();
  r.rep("s", "busy");
  r.rep("s", "idle", { bg: 0 });               // work-flag 의 Stop — 다른 훅이 이 턴을 막는 중
  r.advance(1_500);
  r.rep("s", "busy", { hold: true });          // 기록 게이트가 막았다
  r.advance(3_000);
  r.rep("s", "idle", { bg: 0 });               // 이어 간 턴의 끝(도구 없이 말만 — 사이 busy 없음 · 몇 초 만에 끝났다)
  const at = r.sec();
  r.advance(60_000);
  assert.deepEqual(r.dones().map((e) => e.at), [at], "막힌 턴 끝은 버리고 · 이어 간 턴의 끝은 민다(뒤늦은 hold 가 그 끝을 삼키면 안 된다)");
});

test("[H2] «이어 간다» 가 idle 앞에 왔다 — 곧 온 idle 하나만 버린다", () => {
  const r = rig();
  r.rep("s", "busy");
  r.rep("s", "busy", { hold: true });          // 막은 훅이 work-flag 보다 빨랐다
  r.advance(300);
  r.rep("s", "idle", { bg: 0 });
  r.advance(60_000);
  assert.equal(r.dones().length, 0, "먼저 온 hold 가 그 idle 을 버린다");
  r.rep("s", "idle", { bg: 0 }); r.advance(6_000);
  assert.equal(r.dones().length, 1, "hold 는 한 번만 — 다음 idle 은 끝");
  //  묵은 hold — idle 이 안 오면(보고 실패) 저절로 사라진다
  r.rep("s", "busy"); r.rep("s", "busy", { hold: true }); r.advance(20_000);
  r.rep("s", "idle", { bg: 0 }); r.advance(6_000);
  assert.equal(r.dones().length, 2, "holdMs 가 지난 hold 는 idle 을 삼키지 않는다");
});

test("[H3] «이어 간다» 가 끝이 나간 뒤 왔다 — 다음 끝을 다시 민다", () => {
  const r = rig();
  r.rep("s", "busy"); r.rep("s", "idle", { bg: 0 }); r.advance(6_000);
  assert.equal(r.dones().length, 1);
  r.rep("s", "busy", { hold: true });          // 너무 늦은 hold
  r.rep("s", "idle", { bg: 0 }); r.advance(6_000);
  assert.equal(r.dones().length, 2, "이어 간 턴의 진짜 끝도 알린다(묻히지 않게)");
});

test("[H4] 막은 훅이 둘 — 어느 순서든 이어 간 턴의 끝은 민다", () => {
  for (const order of [["idle", "hold", "hold"], ["hold", "idle", "hold"], ["hold", "hold", "idle"]]) {
    const r = rig();
    r.rep("s", "busy");
    for (const step of order) {
      if (step === "idle") r.rep("s", "idle", { bg: 0 });
      else r.n.report("s", { phase: "busy", hold: true, bg: null, wake: null, at: r.sec(), raw: null }, (c) => r.out.push({ id: "s", ...c }));
      r.advance(400);
    }
    r.advance(2_000);
    r.rep("s", "idle", { bg: 0 });               // 이어 간 턴의 끝 — 몇 초 만에 · 사이 busy 없음
    const at = r.sec();
    r.advance(60_000);
    assert.deepEqual(r.dones().map((e) => e.at), [at], `순서 ${order.join("→")}`);
  }
});

test("[W1] 남은 작업이 30분 넘게 그대로면 끝으로 민다 · 그 사이 움직이면 상한을 걷는다", () => {
  const r = rig();
  r.rep("s", "busy"); r.rep("s", "idle", { bg: 1 });   // 띄워 두고 잊은 서버
  r.advance(29 * 60_000); assert.equal(r.dones().length, 0);
  r.rep("s", "idle", { bg: 1 });                        // 같은 셈의 재보고는 상한을 미루지 않는다
  r.advance(60_000 + 1);
  assert.equal(r.dones().length, 1, "30분에 끝");
  //  상한 안에 AI 가 깨어 다시 일하면 상한은 걷힌다
  r.rep("s", "busy"); r.rep("s", "idle", { bg: 1 }); r.advance(10 * 60_000);
  r.rep("s", "busy"); r.advance(25 * 60_000);
  assert.equal(r.dones().length, 1, "움직였으니 그 상한은 없다");
  assert.equal(r.n.levelOf("s"), "busy");
});

test("[W2] 묻다가 · 모를 때 남은 작업을 두고 끝낸 턴도 30분 상한을 건다", () => {
  const r = rig();
  r.rep("s", "waiting");                                 // 승인을 물었다 — 승인 뒤 busy 보고 없이 곧 턴이 끝났다
  r.rep("s", "idle", { bg: 1 });
  r.advance(30 * 60_000 + 1);
  assert.equal(r.dones().length, 1, "묻던 세션도 상한에 끝");
  //  게이트웨이가 막 켜져 이 세션을 모른다 — 저장된 전이 없이 남은 작업이 있는 idle
  r.n.report("u", { phase: "idle", bg: 2, wake: null, at: r.sec(), raw: null }, (c) => r.out.push({ id: "u", ...c }));
  r.advance(30 * 60_000 + 1);
  assert.equal(r.dones().filter((e) => e.id === "u").length, 1, "모를 때도 상한에 끝");
});

test("[C1] 게이트웨이가 막 켜졌다 — 저장된 전이의 prev 를 쓴다 · 첫 idle 은 끝이 아니다", () => {
  const r = rig();
  //  이 게이트웨이는 s 를 처음 본다 — 저장된 단계는 busy 였다(재시작 전 보고)
  r.n.report("s", { phase: "idle", bg: 0, wake: null, at: r.sec(), raw: { prev: "busy", phase: "idle", at: r.sec() } }, (c) => r.out.push({ id: "s", ...c }));
  r.advance(6_000);
  assert.equal(r.dones().length, 1, "재시작을 건너온 턴의 끝도 민다");
  r.n.report("t", { phase: "idle", bg: 0, wake: null, at: r.sec(), raw: { prev: null, phase: "idle", at: r.sec() } }, (c) => r.out.push({ id: "t", ...c }));
  r.advance(6_000);
  assert.equal(r.dones().filter((e) => e.id === "t").length, 0, "첫 보고가 idle 이면 쉬고 있을 뿐");
});

test("[L1] 기억 상한 — 가장 오래 안 본 세션을 타이머째 잊는다", () => {
  const r = rig({ maxSessions: 2 });
  r.rep("a", "busy"); r.rep("a", "idle", { bg: 0 });   // a 는 가라앉히는 중
  r.rep("b", "busy"); r.rep("c", "busy");               // a 가 밀려난다
  assert.equal(r.n.size(), 2);
  r.advance(6_000);
  assert.equal(r.dones().filter((e) => e.id === "a").length, 0, "잊은 세션의 타이머는 안 돈다");
  assert.equal(r.timers.size, 0);
});

test("[E1] 단계 없는 보고(활동 시각만)는 아무것도 안 한다", () => {
  const r = rig();
  r.rep("s", "busy"); const before = r.out.length;
  r.rep("s", undefined);
  assert.equal(r.out.length, before);
});

//  배선 — 판정이 맞아도 아무도 안 부르면 그대로다(#1820 부류). 활동 보고 라우트의 두 갈래(중앙 · 노드)가 이 판정을 거쳐서만 민다는 사실만 본다.
test("[G1] 배선 — 활동 보고의 두 갈래가 turnNotify 를 거쳐서만 사건을 민다", async () => {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const src = readFileSync(path.join(process.cwd(), "src/terminal/routes.ts"), "utf8");
  const i = src.indexOf('app.post("/api/ui/terminal/sessions/:id/active"');
  const blk = src.slice(i, src.indexOf("\n  }));", i));
  assert.ok(i > 0 && blk.length > 0, "활동 보고 라우트를 찾지 못했다");
  assert.equal((blk.match(/turnNotify\.report\(/g) || []).length, 4, "중앙·노드 두 갈래 × (이어 간다 · 보고)");
  assert.equal((blk.match(/notifyPhaseChange\(/g) || []).length, 4, "사건은 turnNotify 의 emit 안에서만 민다");
  assert.ok(blk.indexOf("if (hold) {") < blk.indexOf("reportSessionActivity("), "«이어 간다» 는 단계를 새기기 전에 돌아간다(저장된 단계를 안 건드린다)");
  assert.ok(!/if \(change\) void notifyPhaseChange/.test(blk), "전이를 곧장 미는 옛 길이 남아 있지 않다");
  assert.ok(/body\.hold === true/.test(blk), "«이어 간다» 를 받는다");
});
