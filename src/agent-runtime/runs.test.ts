// 실행을 같은 말로 보는 층 — 순수 시험(#6667). 엣지 표의 행마다 하나. 아래 기능은 가짜이고, 진짜 기능이 주는 모양은 capabilities/runs.pg-test 가 잰다.
import assert from "node:assert/strict";
import { HttpError } from "../http-error.js";
import { cancelRun, fromAi, fromAppJob, fromConversation, fromJob, fromSession, fromTask, getRun, listRuns, parseRef, sayToRun, startRun, type RunInfo, type RunsDeps } from "./runs.js";

let n = 0;
const t = async (name: string, fn: () => unknown): Promise<void> => { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}\n${(e as Error).message}`); process.exitCode = 1; } };
const err = async (p: Promise<unknown>): Promise<{ status: number; code: unknown; message: string }> => { try { await p; } catch (e) { return { status: (e as HttpError).status, code: (e as HttpError).body?.code, message: (e as Error).message }; } return { status: 0, code: null, message: "" }; };

type Rows = Record<string, any>;
const conv = (o: Rows = {}): RunInfo => fromConversation({ id: "r3", state: "running", stopping: false, title: "보고서", agent: "리브", requester: "u1", where: "메신저 대화", startedAt: "2026-12-21T01:00:00.000Z", endedAt: null, note: null, ...o });
/** 가짜 아래 기능 — 부른 것을 적고, 정한 답을 준다. 답이 함수면 부른다(오류를 낼 때). */
function world(o: { replies?: Rows; sessions?: Rows[]; conversations?: RunInfo[]; ofRuns?: number[]; coreRuns?: Record<number, string>; agent?: string | null } = {}) {
  const calls: Array<[string, Rows]> = [], did: string[] = [];
  const d: RunsDeps = {
    async call(name, input) { calls.push([name, input]); const r = o.replies?.[name]; return typeof r === "function" ? r(input) : r ?? { runs: [], jobs: [], tasks: [] }; },
    jobsOfRuns: async () => new Set(o.ofRuns ?? []), coreRunsOf: async (ids) => ids.flatMap((n) => (o.coreRuns?.[n] ? [o.coreRuns[n]!] : [])),
    conversation: { list: async () => o.conversations ?? [], get: async (id) => (o.conversations ?? []).find((c) => c.ref === `conversation:${id}`) ?? null, cancel: async (id) => { did.push(`멈춤 ${id}`); } },
    session: { list: async () => o.sessions ?? [], say: async (id, text) => { did.push(`말 ${id} ${text}`); }, interrupt: async (id) => { did.push(`끊기 ${id}`); } },
    defaultAgent: async () => (o.agent === undefined ? "liv" : o.agent),
  };
  return { d, calls, did, names: () => calls.map((c) => c[0]) };
}
const S = (o: Rows = {}): Rows => ({ id: "box-a-1", label: "내 세션", owner: "u1", created: 1, agentState: "idle", ...o });

await t("S1 길마다의 상태 글을 같은 이름으로 — 모르는 글을 끝났다고 읽지 않는다", () => {
  const want: Rows = { queued: "queued", dispatched: "queued", starting: "queued", running: "running", done: "done", failed: "failed", timeout: "failed", canceled: "cancelled", 처음보는글: "running" };
  for (const [raw, state] of Object.entries(want)) for (const f of [fromAi, fromJob, fromAppJob, fromTask] as Array<(r: Rows) => RunInfo>) assert.equal(f({ id: 1, status: raw }).state, state, raw);
});
await t("S2 멈추라고 했지만 아직 도는 것은 stopping — 끝난 것은 끝난 그대로", () => {
  const a = fromJob({ id: 1, status: "running", cancel_requested: true }); assert.equal(a.state, "stopping"); assert.equal(typeof a.can.cancel, "string");
  assert.equal(fromJob({ id: 1, status: "done", cancel_requested: true }).state, "done"); assert.equal(conv({ stopping: true }).state, "stopping"); assert.equal(conv({ stopping: true, state: "cancelled" }).state, "cancelled");
});
await t("S3 AI 가 일하는 것 · 모델을 한 번 부른 것 · AI 없는 서버 작업을 가른다", () => {
  assert.deepEqual([fromAi({ id: 1, status: "done", kind: "single" }).kind, fromAi({ id: 1, status: "done", kind: "agent" }).kind, fromTask({ id: 1, status: "done" }).kind, fromTask({ id: 1, status: "done", exec_profile: "action" }).kind, fromAppJob({ id: 1, status: "done" }).kind, fromSession(S()).kind], ["one_shot", "agent", "agent", "server_work", "server_work", "session"]);
});
await t("S4 세션 — 일하는 중 · 사람을 기다림 · 쉼 · AI 가 끝남", () => {
  assert.deepEqual([S({ agentState: "busy" }), S({ agentState: "offline", working: true }), S({ agentState: "waiting" }), S({ agentState: "offline", awaiting: true, working: true }), S()].map((x) => fromSession(x).state), ["running", "running", "waiting", "waiting", "idle"]);
  assert.deepEqual([fromSession(S({ created: 1797854806 })).started_at, fromSession(S({ created: 0 })).started_at], ["2026-12-21T12:06:46.000Z", null], "세션의 created 는 초다");
  const far = fromSession(S({ agentState: "busy", node: { id: "n-1", name: "집 노트북", online: true } }));
  assert.deepEqual([far.where, far.state, far.can.say], ["집 노트북", "running", true]); assert.match(String(far.can.cancel), /다른 컴퓨터/, "못 멈추는 것을 멈출 수 있다고 하지 않는다"); assert.equal(fromSession(S({ agentState: "busy" })).can.cancel, true);
  const gone = fromSession(S({ agentState: "exited" })); assert.equal(typeof gone.can.say, "string"); assert.equal(fromSession(S()).can.say, true);
});

const mixed = () => world({
  replies: { app_ai_runs: { runs: [{ id: 5, status: "done", started_at: "2026-12-21T03:00:00Z", prompt_preview: "끝난 것" }, { id: 6, status: "running", started_at: "2026-12-21T02:00:00Z", label: "도는 것" }] }, agent_job_list: { jobs: [{ id: 8, status: "running" }, { id: 9, status: "running", label: "직접 보낸 것", started_at: "2026-12-21T00:30:00Z" }] },
    delegate_list: { tasks: [{ id: 7, status: "queued", prompt: "\n  빌드\n자세히", result: { 비밀: 1 } }] }, app_jobs: () => { throw new HttpError(403, "권한 없음"); } },
  sessions: [S(), S({ id: "box-a-2", agentState: "busy", created: Date.parse("2026-12-21T04:00:00Z") / 1000 })], conversations: [conv()], ofRuns: [8],
});
await t("L1·L3·L4 열린 것만 — 시작 전이 앞, 그다음 새것부터 · 다른 길이 띄운 작업은 두 번 나오지 않는다", async () => {
  const r = await listRuns({ open: true, limit: 20 }, mixed().d); assert.deepEqual(r.runs.map((x) => x.ref), ["node:7", "session:box-a-2", "ai:6", "conversation:r3", "job:9"]); assert.equal(r.runs[0]!.title, "빌드");
  const all = await listRuns({ open: false, limit: 20 }, mixed().d); assert.ok(all.runs.some((x) => x.ref === "ai:5") && all.runs.some((x) => x.ref === "session:box-a-1") && !all.runs.some((x) => x.ref === "job:8"));
  assert.equal((await listRuns({ open: false, limit: 2 }, mixed().d)).runs.length, 2);
});
await t("L1b 앱이 부른 에이전트는 앱의 번호로 한 번만 보인다 — 그 번호가 가리키는 대화 실행은 빠지고, 다른 대화와 아직 붙지 않은 번호는 그대로다", async () => {
  const w = () => world({ replies: { app_ai_runs: { runs: [{ id: 20, status: "running", executor: "agent", label: "앱이 맡김" }, { id: 21, status: "queued", executor: "agent", label: "막 맡김" }, { id: 22, status: "running", executor: "job", label: "보통 실행" }] } }, coreRuns: { 20: "r3", 22: "r4" }, conversations: [conv(), conv({ id: "r4" }), conv({ id: "r5" })] });
  const refs = (r: { runs: RunInfo[] }): string[] => r.runs.map((x) => x.ref).sort();
  const all = await listRuns({ open: true, limit: 20 }, w().d); assert.deepEqual(refs(all), ["ai:20", "ai:21", "ai:22", "conversation:r4", "conversation:r5"]); assert.equal(all.runs.find((x) => x.ref === "ai:20")!.where, "에이전트");
  assert.deepEqual(refs(await listRuns({ open: true, limit: 20, source: "conversation" }, w().d)), ["conversation:r3", "conversation:r4", "conversation:r5"], "대화만 볼 때는 앱의 번호가 없으니 그대로 보인다");
});
await t("L2 볼 수 없는 길은 까닭과 함께 알리고 나머지는 보인다 — 고장은 숨기지 않는다", async () => {
  const r = await listRuns({ open: true, limit: 20 }, mixed().d); assert.deepEqual(r.unavailable, { app_job: "권한 없음" });
  await assert.rejects(listRuns({ open: true, limit: 20 }, world({ replies: { delegate_list: () => { throw new Error("DB 끊김"); } } }).d), /DB 끊김/);
  const one = mixed(); await listRuns({ source: "node", open: true, limit: 5 }, one.d); assert.deepEqual(one.names(), ["delegate_list"]);
});
await t("V2 목록에는 결과 본문이 없고, 하나 보기에는 있다", async () => {
  const w = mixed(); const r = await listRuns({ open: false, limit: 20 }, w.d); assert.ok(r.runs.every((x) => x.result === undefined)); assert.ok(!JSON.stringify(r).includes("비밀"));
  const one = await getRun("ai:5", world({ replies: { app_ai_run_get: { id: 5, status: "done", result: { text: "답", json: null } } } }).d); assert.equal(one.result, "답");
  assert.equal((await getRun("node:7", world({ replies: { delegate_status: { task: { id: 7, status: "done", result: { summary: "다 됐다" } } } } }).d)).result, "다 됐다");
});
await t("V1 남이 맡긴 대화는 상태만 — 제목이 없으면 에이전트 이름만 말한다", () => { const v = conv({ title: null }); assert.ok(v.title.includes("리브") && !v.title.includes("보고서") && v.result === undefined); });

await t("C1 끝난 것은 멈추지 않는다 — 아래 기능을 부르지 않는다", async () => {
  const w = world({ replies: { app_ai_run_get: { id: 5, status: "done" } } }); const e = await err(cancelRun("ai:5", w.d)); assert.equal(e.status, 409); assert.deepEqual(w.names(), ["app_ai_run_get"]);
});
await t("C2 도는 것을 멈추면 그 길의 멈춤을 한 번 부르고, 아직 돌면 멈추는 중이라고 한다", async () => {
  for (const [ref, get, cancel, shape] of [["ai:5", "app_ai_run_get", "app_ai_run_cancel", (s: string) => ({ id: 5, status: s })], ["job:5", "agent_job_get", "agent_job_cancel", (s: string) => ({ id: 5, status: s })], ["node:5", "delegate_status", "delegate_cancel", (s: string) => ({ task: { id: 5, status: s } })], ["app_job:5", "app_job_get", "app_job_cancel", (s: string) => ({ id: 5, status: s })]] as const) {
    const slow = world({ replies: { [get]: shape("running") } }); assert.equal((await cancelRun(ref, slow.d)).state, "stopping"); assert.deepEqual(slow.calls.filter((c) => c[0] === cancel), [[cancel, { id: 5 }]]);
    let s = "running"; const fast = world({ replies: { [get]: () => shape(s), [cancel]: () => { s = "canceled"; } } }); assert.equal((await cancelRun(ref, fast.d)).state, "cancelled", ref);
  }
  const c = world({ conversations: [conv()] }); assert.equal((await cancelRun("conversation:r3", c.d)).state, "stopping"); assert.deepEqual(c.did, ["멈춤 r3"]);
});
await t("C3 쉬는 세션은 멈출 것이 없고, 일하는 세션은 그 턴을 끊는다", async () => {
  const idle = world({ sessions: [S()] }); assert.equal((await err(cancelRun("session:box-a-1", idle.d))).status, 409); assert.deepEqual(idle.did, []);
  const busy = world({ sessions: [S({ agentState: "busy" })] }); assert.equal((await cancelRun("session:box-a-1", busy.d)).state, "stopping"); assert.deepEqual(busy.did, ["끊기 box-a-1"]);
});
await t("Y1 말 보태기 — 세션에 넣은 것은 «전했다» 까지 · 받지 못하는 길은 까닭 · 빈 말은 받지 않는다", async () => {
  const w = world({ sessions: [S()], conversations: [conv()], replies: { delegate_status: { task: { id: 7, status: "running" } } } }); const r = await sayToRun("session:box-a-1", "이어서", w.d); assert.equal(r.state, "delivered"); assert.deepEqual(w.did, ["말 box-a-1 이어서"]);
  for (const ref of ["node:7", "conversation:r3"]) { const e = await err(sayToRun(ref, "x", w.d)); assert.equal(e.status, 409); assert.equal(e.message, (await getRun(ref, w.d)).can.say); }
  assert.equal((await err(sayToRun("session:box-a-1", "  ", w.d))).status, 400); assert.equal((await err(sayToRun("session:box-a-1", "x", world({ sessions: [S({ agentState: "exited" })] }).d))).status, 409);
  assert.equal((await err(sayToRun("session:box-a-9", "x", w.d))).status, 404); assert.equal(w.did.length, 1);
});
await t("Y2 이번 말에만 적용할 답변 방식은 대화 입력창과 같은 글로 붙고, 잘못된 값은 보내지 않는다", async () => {
  const w = world({ sessions: [S()] });
  await sayToRun("session:box-a-1", "이어서", w.d, { response: " 세 줄로 " }); await sayToRun("session:box-a-1", "다음", w.d, {});
  assert.deepEqual(w.did, ["말 box-a-1 이어서\n\n[이번 요청에만 적용할 답변 방식]\n세 줄로", "말 box-a-1 다음"]);
  for (const bad of [{ response: "가".repeat(501) }, { notes: "남길 메모" }, "짧게"]) assert.equal((await err(sayToRun("session:box-a-1", "이어서", w.d, bad))).status, 400);
  assert.equal(w.did.length, 2);
});
await t("T1 에이전트 깨우기 — 고르지 않으면 기본 에이전트, 없으면 시작하지 않는다 · 할 일은 받지 않는다", async () => {
  const made = { agent_run_now: { run: { id: "r3", ref: "conversation:r3", status: "queued", label: "리브 · 지금 깨움" }, agent: "liv", routine: null } }, conversations = [conv({ state: "queued", title: "리브 · 지금 깨움" })];
  const a = world({ replies: made, conversations }), r = await startRun({ to: "agent" }, a.d);
  assert.deepEqual([r.ref, r.state, r.kind, r.title], ["conversation:r3", "queued", "agent", "리브 · 지금 깨움"]); assert.deepEqual(a.calls, [["agent_run_now", { agent: "liv" }]]);
  const b = world({ replies: made, conversations }); await startRun({ to: "agent:raon" }, b.d); assert.deepEqual(b.calls[0]![1], { agent: "raon" });
  const c = world({ agent: null }); assert.equal((await err(startRun({ to: "agent" }, c.d))).status, 409); assert.equal((await err(startRun({ to: "agent:raon", prompt: "정리" }, c.d))).status, 400); assert.equal(c.calls.length, 0);
  assert.equal((await err(startRun({ to: "node" }, c.d))).status, 400); assert.equal((await err(startRun({ to: "session:box-a-1" }, c.d))).status, 400);
});
await t("T2 노드에 맡기기 — 자리가 없으면 거절, 줄을 섰으면 대기 중", async () => {
  const no = await err(startRun({ to: "node", prompt: "빌드" }, world({ replies: { delegate_run: { no_capacity: true, reason: "노드 없음" } } }).d)); assert.equal(no.status, 409); assert.ok(no.message.includes("노드 없음"));
  const q = world({ replies: { delegate_run: { task: { id: 7, status: "queued", prompt: "빌드" }, queued: true } } }); assert.equal((await startRun({ to: "node:mac-1", prompt: "빌드" }, q.d)).state, "queued"); assert.deepEqual(q.calls[0]![1], { prompt: "빌드", node: "mac-1", wait: false, queue: true });
});
await t("T3 정기 업무 — 낳은 실행을 돌려주고, 글을 넣은 것은 «전했다», 시작하지 못한 것은 까닭", async () => {
  const go = (reply: Rows, more: Rows = {}) => startRun({ to: "schedule:agent:raon:daily", ...more }, world({ replies: { cron_run_now: reply, app_ai_run_get: { id: 5, status: "running" }, delegate_status: { task: { id: 7, status: "running" } } } }).d);
  //  에이전트의 정기 업무는 대화 실행을 낳고, 그 밖의 것은 종전 번호다.
  assert.equal((await startRun({ to: "schedule:agent:liv:daily" }, world({ conversations: [conv()], replies: { cron_run_now: { status: "ok", summary: { run: "conversation:r3" } } } }).d)).ref, "conversation:r3");
  assert.equal((await go({ status: "ok", summary: { run: 5 } })).ref, "ai:5"); assert.equal((await go({ status: "ok", summary: { task_id: 7 } })).ref, "node:7");
  const sent = await go({ status: "ok", summary: { injected: true, tmux: "box-m-1" } }); assert.deepEqual([sent.ref, sent.state], ["session:box-m-1", "delivered"]); assert.equal((await go({ status: "ok", summary: { synced: 3 } })).state, "done");
  for (const r of [{ status: "error", summary: { error: "세션 없음" } }, { status: "ok", summary: { skipped: "앞 실행이 돈다", task_id: 7 } }, { status: "skipped", summary: "꺼져 있다" }]) { const e = await err(go(r)); assert.equal(e.status, 409); assert.match(e.message, /세션 없음|앞 실행이 돈다|꺼져 있다/); }
  assert.equal((await err(go({ status: "ok", summary: {} }, { prompt: "다른 일" }))).status, 400);
});
await t("P1 틀린 번호는 아래 기능을 부르기 전에 거절한다", async () => {
  const w = world(); for (const ref of ["", "ai", "ai:", "ai:x", "ai:0", "ai:-1", "ai:1 OR 1", "ghost:1", "node:1e3", "session:a b", "session:'x", "schedule:x"]) { assert.equal((await err(getRun(ref, w.d))).status, 400, ref); assert.equal((await err(cancelRun(ref, w.d))).status, 400, ref); }
  for (const to of ["", "ghost", "schedule", "session", "node:a b", "agent:"]) assert.equal((await err(startRun({ to, prompt: "x" }, w.d))).status, 400, to); assert.equal(w.calls.length, 0); assert.deepEqual(parseRef("session:box-a_b.c-1"), { source: "session", id: "box-a_b.c-1" });
});
console.log(`\n${n} 통과`);
