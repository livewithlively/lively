// AI · 예약 작업이 연 세션의 «작업을 마쳤어요» 는 알리지 않는다 (#6832, 원준 2026-12-24 «응 그 알림도 꺼줘»).
//
//  서버가 미는 실제 함수(src/terminal/routes.ts notifyPhaseChange)를 소스에서 떼어 돌린다 — 배너(publishNotify) · 휴대폰(pushSessionPhase)
//   · 리브의 답(maybeNotifyLivAnswer)이 각각 나갔는지 센다.
//
//  엣지 표(세션 × 전이 → 배너 · 휴대폰).
//   D1 위탁 워커 · 완료 → 없음            D2 보조 작업 · 완료 → 없음
//   D3 내 컴퓨터의 워커(저장된 상태 없음) · 완료 → 없음 — 폴더 · 종류를 목록 행에서 받는다
//   D4 사람 세션 · 완료 → 나간다           D5 ★ 리브 대화(kind=task · 위탁 기록 없음) · 완료 → 나가고 리브의 답도 남는다
//   D6 ★ 위탁 워커 · 확인 요청(waiting) → 나간다 — 사람이 답해야 진행된다
//   D7 위탁 기록 조회 실패 · 완료 → 나간다   D8 위탁 워커 · 시작(idle→busy) → 사건은 종전대로 흐른다(배너가 아닌 전이)
//   P1~P4 데스크톱 앱이 목록으로 직접 만드는 길(client-core diffSessions) — 위탁 · 보조는 완료 없음, 확인 요청은 있음, 사람 세션은 완료 있음
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transform } from "esbuild";
import { NOTIFY, diffSessions, phaseEventKind, sessionNotifyName, snapshotSessions } from "../kit/client-core/notify.mjs";

const src = readFileSync(new URL("../src/terminal/routes.ts", import.meta.url), "utf8");
const body = /const notifyPhaseChange = async[\s\S]*?\n  \};/.exec(src)?.[0];
assert.ok(body, "notifyPhaseChange 를 못 찾았다");
const js = (await transform(body, { loader: "ts" })).code.replace(/\bimport\(/g, "__import(");

let n = 0;
const ok = (v, msg) => { assert.ok(v, msg); n++; };

/** 실제 함수를 한 번 돌린다. `marked` = 위탁 기록이 있는 세션 id. */
async function run({ id = "box-x-1", state, info = {}, change, marked = [], fail = false }) {
  const out = { banner: 0, push: 0, liv: 0, asked: [] };
  const env = {
    NOTIFY, phaseEventKind, sessionNotifyName,
    isHelperLaunch: () => false, helperIdsOf: () => [],
    accountRoutesActive: () => false, notifyAccountOf: async () => null, hereSlug: () => "ws",
    phaseNotifyName: async () => "이름", sessionEventKey: () => "k",
    publishNotify: () => { out.banner++; }, pushSessionPhase: () => { out.push++; },
    logger: { warn() {} },
    isMachineOpenedSession: async (s) => {
      out.asked.push(s);
      if (fail) throw new Error("db");
      return s.kind === "auxiliary" || marked.includes(s.id) || /delegated\/task-\d+/.test(String(s.dir || ""));
    },
    __import: async (p) => p.includes("answer-notify")
      ? { maybeNotifyLivAnswer: async () => { out.liv++; } }
      : { getLivProfile: async () => null },
  };
  const fn = new Function(...Object.keys(env), `${js}\nreturn notifyPhaseChange;`)(...Object.values(env));
  await fn(id, "won", { at: 1, ...change }, null, info, state);
  return out;
}
const DONE = { prev: "busy", phase: "idle" }, WAIT = { prev: "busy", phase: "waiting" }, START = { prev: "idle", phase: "busy" };
const sent = (o) => o.banner === 1 && o.push === 1;
const quiet = (o) => o.banner === 0 && o.push === 0;

ok(quiet(await run({ id: "box-w-1", state: { kind: "task", dir: "/w" }, change: DONE, marked: ["box-w-1"] })), "D1 위탁 워커의 완료는 배너도 휴대폰도 없다");
ok(quiet(await run({ state: { kind: "auxiliary", dir: "/w" }, change: DONE })), "D2 보조 작업의 완료도 없다");
{
  const o = await run({ state: undefined, info: { nodeId: "mac", workDir: "/u/delegated/task-77", kind: "task" }, change: DONE });
  ok(quiet(o), "D3 내 컴퓨터에서 도는 워커도 없다");
  assert.deepEqual(o.asked, [{ id: "box-x-1", owner: "won", dir: "/u/delegated/task-77", kind: "task" }], "D3 폴더와 종류를 목록 행에서 받는다"); n++;
}
ok(sent(await run({ state: { kind: "human", dir: "/p" }, change: DONE })), "D4 사람 세션의 완료는 그대로 알린다");
{
  const o = await run({ id: "box-liv", state: { kind: "task", dir: "/home/liv" }, change: DONE });
  ok(sent(o) && o.liv === 1, "D5 리브 대화의 완료와 리브의 답은 그대로 알린다");
}
{
  const o = await run({ id: "box-w-1", state: { kind: "task" }, change: WAIT, marked: ["box-w-1"] });
  ok(sent(o), "D6 위탁 워커라도 사람의 확인을 기다리면 알린다");
}
ok(sent(await run({ state: { kind: "human" }, change: DONE, fail: true })), "D7 위탁 기록을 못 읽으면 알린다");
ok((await run({ id: "box-w-1", state: { kind: "task" }, change: START, marked: ["box-w-1"] })).banner === 1, "D8 시작 전이는 종전대로 흐른다");
ok(/nodeId: ns\.node\.id, workDir: ns\.dir, kind: ns\.kind \}/.test(src), "D3 배선 — 내 컴퓨터 갈래가 폴더와 종류를 넘긴다");

const S = (o) => ({ id: "box-1", owned: true, harness: "claude", label: "일", working: false, awaiting: false, ...o });
const kinds = (a, b) => diffSessions(snapshotSessions([S(a)]), snapshotSessions([S(b)])).map((e) => e.kind);
const task = { id: 41 };
assert.deepEqual(kinds({ working: true, task, kind: "task" }, { task, kind: "task" }), [], "P1 위탁 워커의 완료는 앱도 안 만든다"); n++;
assert.deepEqual(kinds({ working: true, kind: "auxiliary" }, { kind: "auxiliary" }), [], "P2 보조 작업도"); n++;
assert.deepEqual(kinds({ working: true, task }, { awaiting: true, task }), [NOTIFY.WAITING], "P3 확인 요청은 알린다"); n++;
assert.deepEqual(kinds({ working: true, kind: "human" }, { kind: "human" }), [NOTIFY.DONE], "P4 사람 세션의 완료는 알린다"); n++;
assert.deepEqual(kinds({ working: true, kind: "task" }, { kind: "task" }), [NOTIFY.DONE], "P4 위탁 기록이 없는 kind=task(리브 대화)는 알린다"); n++;

console.log(`#6832 AI·예약 작업이 연 세션의 완료 알림: ${n} passed`);
