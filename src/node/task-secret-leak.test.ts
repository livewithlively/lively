// 위탁의 기록과 응답에 비밀이 평문으로 남지 않는가 (#4422) — 사양 엣지 표 L1~L4.
//
//  사고(2026-09-22 위탁 #4074): 윈도우 노드에서 `psmux new-session` 이 실패하자 Node 의 execFile 오류 문장
//   "Command failed: <argv 전체>" 가 그대로 `org_task.result.last_assign.reason` 에 저장됐다. 그때는 리스 env 가
//   tmux 명령줄(`-e CLAUDE_CODE_OAUTH_TOKEN=<평문>`)에 펼쳐져 있었으므로 그 문장에 토큰이 통째로 실렸고,
//   `delegate_status`/`delegate_list` 로 읽혔다.
//
//  지금 판은 명령줄에 비밀을 싣지 않는다 — 그것은 work-pane.test(N1 · N12 · N14)와 agent-jobs/work-runner.test(W9 · W10 · W14)가 본다. 여기는 그래도 원문이 들어온 때다.
//
//  | #  | 자리                          | 입력                                          | 기대                                    |
//  |----|-------------------------------|-----------------------------------------------|-----------------------------------------|
//  | L1 | noteAssignFailure(저장 직전)  | 앞 버전의 노드가 돌려준 원문(토큰 포함)       | 저장값에 토큰이 없다                    |
//  | L2 | markFinished(저장 직전)       | 옛 행에서 옮겨 온 last_assign·error           | 저장값에 토큰이 없다                    |
//  | L3 | markFinished — AI 가 쓴 요약  | 산문(«Bearer authentication»·MAX_TOKENS=4096) | 산문은 그대로, 토큰 모양만 가림         |
//  | L4 | delegate_status·list(읽기)    | 가림 전에 저장된 옛 행(#4074 모양)            | 응답에 토큰이 없다(DB 는 안 건드린다)   |
import { strict as assert } from "node:assert";
import test from "node:test";

delete process.env.ITEMS_DATABASE_URL;
const { noteAssignFailure, markFinished } = await import("./task-store.js");
const { itemsPool } = await import("../db/client.js");

//  리스 토큰 모양 그대로(setup-token).
const TOKEN = "sk-ant-oat01-" + "Q".repeat(40) + "_leak-probe-" + "7".repeat(30);

// ── L1 · L2 · L3 — 저장 직전 ─────────────────────────
const writes: unknown[][] = [];
(itemsPool as unknown as { query: unknown }).query = async (_sql: string, params: unknown[]) => {
  writes.push(params);
  return { rows: [], rowCount: 1 };
};
//  구 노드가 돌려주는 원문 모양 그대로 — Node execFile 의 "Command failed: <argv>" + stderr.
const RAW = `Command failed: psmux new-session -d -s box-x -e LANG=C.UTF-8 -e CLAUDE_CODE_OAUTH_TOKEN=${TOKEN} -c C:\\w sh -lc x\npsmux: create session failed`;
test("L1 ★ noteAssignFailure 는 저장 직전에 토큰을 가린다", async () => {
  writes.length = 0;
  await noteAssignFailure(1, "spawn_error", RAW);
  assert.equal(writes.length, 1, "관측 장치 — 저장이 한 번 일어나야 한다");
  const stored = JSON.stringify(writes[0]);
  assert.ok(!stored.includes(TOKEN), "last_assign.reason 에 토큰이 평문으로 저장됐다");
  assert.ok(stored.includes("psmux: create session failed"), "원인 문장은 남는다");
});
test("L2 ★ markFinished 는 옮겨 온 last_assign·실패 문장에서도 토큰을 가린다", async () => {
  writes.length = 0;
  await markFinished(2, false, { reason: "no_capacity_timeout", last_assign: { code: "spawn_error", reason: RAW } }, `대기 시간 초과(10분) — ${RAW}`);
  assert.ok(writes.length >= 1, "관측 장치 — 저장이 일어나야 한다");
  const stored = JSON.stringify(writes[0]);
  assert.ok(!stored.includes(TOKEN), "result.last_assign·error 에 토큰이 평문으로 저장됐다");
  assert.ok(stored.includes("no_capacity_timeout") && stored.includes("psmux: create session failed"), "나머지 결과·원인 문장은 그대로 저장된다");
});

test("L3 markFinished 는 AI 가 쓴 요약의 산문을 망가뜨리지 않고 토큰 모양만 가린다", async () => {
  writes.length = 0;
  const prose = "Added Bearer authentication middleware; set MAX_TOKENS=4096 and GH_TOKEN=abc in CI";
  await markFinished(3, true, { summary: `${prose}\nleaked: ${TOKEN}` }, null);
  const stored = JSON.parse(String(writes[0][2])) as { summary: string };
  assert.ok(stored.summary.startsWith(prose), `산문이 바뀌었다: ${stored.summary.slice(0, 120)}`);
  assert.ok(!stored.summary.includes(TOKEN), "요약에 섞인 토큰은 가려야 한다");
});

test("L4 ★ delegate_status·list 는 가림 전에 저장된 옛 행도 응답에서 가린다", async () => {
  //  2026-09-22 #4074 행의 모양 그대로 — last_assign.reason 에 원문, error 는 비었다.
  const old = {
    id: 4074, requester: "t4422-probe", status: "canceled", result: { last_assign: { code: "spawn_error", reason: RAW, at: "2026-09-22T07:05:26Z" } },
    error: null, prompt: "p", harness: "claude", node_id: null, session_id: null, task_dir: null,
  };
  (itemsPool as unknown as { query: unknown }).query = async () => ({ rows: [old], rowCount: 1 });
  const { delegateCapabilities } = await import("../capabilities/delegate.js");
  const cap = (name: string) => delegateCapabilities.find((c) => c.name === name)!;
  const user = { userId: "t4422-probe", scopes: ["admin"] };
  const one = await (cap("delegate_status").handler as (i: unknown, u: unknown) => Promise<unknown>)({ id: 4074 }, user);
  const many = await (cap("delegate_list").handler as (i: unknown, u: unknown) => Promise<unknown>)({ all: true }, user);
  for (const [label, body] of [["delegate_status", one], ["delegate_list", many]] as const) {
    const text = JSON.stringify(body);
    assert.ok(text.includes("4074"), `관측 장치 — ${label} 가 그 행을 돌려줘야 한다`);
    assert.ok(!text.includes(TOKEN), `${label} 응답에 옛 행의 토큰이 평문으로 나갔다`);
    assert.ok(text.includes("psmux: create session failed"), `${label} — 원인 문장은 남는다`);
  }
  assert.ok(JSON.stringify(old).includes(TOKEN), "원본 행 객체는 바꾸지 않는다(가린 사본만 나간다)");
});
