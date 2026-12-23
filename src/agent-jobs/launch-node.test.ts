// 에이전트의 작업을 노드에 띄우는 길(#6667) — 순수 판정과 부르는 모양. 노드 쪽의 판은 node/job-pane.test 가 진짜 프로세스로 잰다.
import assert from "node:assert/strict";
import { killNodeJob, launchNodeJob, NODE_OFF, NODE_OLD, nodePaneView, nodeRunRefusal } from "./launch-node.js";
import { JobLaunchError } from "./launch.js";
import { JOB_DIR_PLACEHOLDER } from "./runner.js";
import type { AgentJobRow } from "./store.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
const job = (o: Partial<AgentJobRow> = {}): AgentJobRow => ({ id: 7, session_id: "job-7-0a1b2c3d", label: "CI 지킴이 · 아침", cwd: "/work/agents/ci-keeper", ...o }) as AgentJobRow;
const deps = (fail?: string, refuse: string | null = null) => { const calls: Array<[string, string, Record<string, unknown>]> = []; return { calls, d: { rpc: async (n: string, op: "runJob" | "stopJob", a: Record<string, unknown>) => { calls.push([n, op, a]); if (fail) throw new Error(fail); return {}; }, gatewayUrl: async () => "https://acme.example.com" as string | null, workspace: () => "acme", refusal: async () => refuse } }; };
const O = { nodeId: "mac", agentKey: "ci-keeper" };
const err = async (p: Promise<unknown>): Promise<JobLaunchError> => { try { await p; } catch (e) { return e as JobLaunchError; } throw new Error("던지지 않았다"); };

await t("L1 그 노드에 한 번 부탁한다 — 판이 알아야 할 것만 싣는다", async () => {
  const w = deps(); await launchNodeJob(job(), "SECRET", O, w.d); await launchNodeJob(job({ cwd: "/work/agents/ci-keeper@c12" }), "SECRET", O, w.d); await launchNodeJob(job({ cwd: "/work/apps/agent-record" }), "SECRET", O, w.d);
  assert.deepEqual(w.calls[0], ["mac", "runJob", { jobId: 7, sessionId: "job-7-0a1b2c3d", boot: "SECRET", gatewayUrl: "https://acme.example.com", workspace: "acme", agentKey: "ci-keeper", conversation: null, label: "CI 지킴이 · 아침" }]);
  assert.deepEqual(w.calls.slice(1).map((c) => c[2].conversation), ["c12", null]);
});
await t("L2 꺼져 있거나 끊기면 다시 해 볼 일, 옛 판이면 다시 해도 안 될 일 · 까닭에 비밀이 실리지 않는다", async () => {
  const off = await err(launchNodeJob(job(), "SECRET", O, deps("node-offline").d)); assert.deepEqual([off.message, off.transient], [NODE_OFF, true]);
  const old = await err(launchNodeJob(job(), "SECRET", O, deps("node-unsupported-op:runJob").d)); assert.deepEqual([old.message, old.transient], [NODE_OLD, false]);
  const odd = await err(launchNodeJob(job(), "SECRET", O, deps("spawn failed: SECRET at x").d)); assert.equal(odd.transient, true); assert.ok(!odd.message.includes("SECRET"));
});
await t("L3 남의 폴더 · 세션 번호가 없는 작업 · 바깥 주소를 모르는 배포면 노드에 말하지 않는다", async () => {
  const w = deps(); for (const cwd of ["/work/agents/liv", "/work/agents/liv@c12"]) assert.equal((await err(launchNodeJob(job({ cwd }), "S", O, w.d))).transient, false);
  await err(launchNodeJob(job({ session_id: null }), "S", O, w.d)); await err(launchNodeJob(job({ session_id: "box-a-1" }), "S", O, w.d)); await err(launchNodeJob(job(), "S", O, { ...w.d, gatewayUrl: async () => null })); assert.equal(w.calls.length, 0);
});
await t("L3b 접수 뒤에 쓸 수 없게 된 컴퓨터면 비밀을 보내기 전에 멈춘다", async () => { const w = deps(undefined, "이 컴퓨터를 쓸 수 없어요"); const e = await err(launchNodeJob(job(), "SECRET", O, w.d)); assert.deepEqual([e.message, e.transient, w.calls.length], ["이 컴퓨터를 쓸 수 없어요", false, 0]); });
await t("L4 걷기는 그 노드에, 판이 볼 자리는 자리표와 바깥 주소", async () => {
  const w = deps(); await killNodeJob("job-7-0a1b2c3d", "mac", w.d); assert.deepEqual(w.calls, [["mac", "stopJob", { sessionId: "job-7-0a1b2c3d" }]]); await assert.rejects(killNodeJob("job-7-0a1b2c3d", "mac", deps("node-offline").d));
  //  #6707 — 격리 실행의 판은 중앙의 작업 컨테이너와 같은 자리를 본다. 바깥 주소를 몰라도 된다.
  assert.deepEqual(await nodePaneView({ gatewayUrl: async () => null }, "/work/agents/ci-keeper"), { cwd: "/work/agents/ci-keeper", gateway: "http://127.0.0.1:8080", workspace: null });
  assert.deepEqual(await nodePaneView({ gatewayUrl: async () => "https://acme.example.com/" }), { cwd: JOB_DIR_PLACEHOLDER, gateway: "https://acme.example.com", workspace: null }); await assert.rejects(nodePaneView({ gatewayUrl: async () => null }));
});
await t("L5 어느 컴퓨터에서 돌아도 되나 — 책임자의 것이거나 함께 쓰는 것, 토큰은 주인의 컴퓨터로만", () => {
  const mine = { owner_member: "sm", shared: false }, shared = { owner_member: "wj", shared: true }, other = { owner_member: "wj", shared: false }, KEY = { kind: "workspace_key" }, me = { kind: "member", memberId: "sm" }, pool = { kind: "shared", memberId: "shared-claude-1" }, seat = { kind: "service_seat", memberId: "sm" };
  const r = (n: typeof mine | null, account: { kind: string; memberId?: string }, ownerIsAdmin = false, sponsor: string | null = "sm"): boolean => nodeRunRefusal(n, { sponsor, account, ownerIsAdmin }) === null;
  assert.deepEqual([r(mine, KEY), r(shared, KEY), r(other, KEY), r(null, KEY), r(mine, KEY, false, null), r(shared, KEY, false, null)], [true, true, false, false, false, false]);
  assert.deepEqual([r({ ...mine, enabled: false } as never, KEY), r({ ...shared, session_host: true } as never, KEY)], [false, false], "꺼 둔 노드 · 세션 호스트");
  assert.deepEqual([r(mine, me), r(shared, me), r(shared, me, true)], [true, false, false], "개인 계정은 그 주인의 컴퓨터로만"); assert.deepEqual([r(mine, pool), r(mine, pool, true), r(shared, pool, true), r(mine, seat), r(mine, seat, true)], [false, true, true, false, true], "공용 구독은 주인이 관리자일 때만");
});
console.log(`# ${pass} pass`);
