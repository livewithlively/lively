// #6707 — 내 컴퓨터의 격리 실행에서 도는 에이전트의 작업. 중앙의 작업 컨테이너와 같은 요청을 브로커에 보내는지, 사람의 것이 붙을 수 있는 길에서 멈추는지 본다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnGuestJob, stopGuestJob, type GuestJobDeps } from "./guest-job.js";

function world(o: Partial<GuestJobDeps> & { made?: Record<string, unknown>; fail?: string } = {}) {
  const asked: Array<Record<string, unknown>> = [], panes: string[][] = [];
  const d: GuestJobDeps = { slug: "acme", tz: async () => "Asia/Seoul", ensure: async (slug, req) => { asked.push({ slug, ...req }); return o.made ?? { container: "c", homeless: true }; },
    tmux: async (a) => { panes.push(a); if (o.fail) throw new Error(o.fail); }, ...("slug" in o ? { slug: o.slug! } : {}) };
  return { d, asked, panes };
}
const JOB = { jobId: 7, sessionId: "job-7-0a1b2c3d", boot: "BOOT-SECRET", agentKey: "ci-keeper", conversation: null };

test("★ 사람의 홈 없이 전용 계정으로, 그 에이전트의 폴더에서 돈다 · 대화만의 폴더도 중앙과 같은 이름이다", async () => {
  const w = world(); assert.deepEqual(await spawnGuestJob(JOB, w.d), { sessionId: "job-7-0a1b2c3d", dir: "/work/agents/ci-keeper" });
  assert.deepEqual(w.asked, [{ slug: "acme", sessionId: "job-7-0a1b2c3d", osUser: "box_lvly_job", cwd: "/work/agents/ci-keeper", memMb: 0, memRequestMb: 0, tmux: "inside", homeless: true }]);
  const a = w.panes[0]!; assert.deepEqual([w.panes.length, a[0], a[a.indexOf("-s") + 1], a[a.indexOf("--cwd") + 1]], [1, "new-session", "job-7-0a1b2c3d", "/work/agents/ci-keeper"]); assert.ok(a.includes("LVLY_JOB_ID=7") && a.includes("LIVELY_SESSION_KIND=task"));
  assert.ok(!a.some((x) => x.startsWith("LVLY_JOB_PORT=") || x.startsWith("LVLY_JOB_DIR=")), "보통 노드의 판처럼 중계와 폴더를 따로 정하면 안 된다. 컨테이너 안의 localhost:8080 이 워크스페이스다");
  const c = world(); assert.equal((await spawnGuestJob({ ...JOB, conversation: "c12" }, c.d)).dir, "/work/agents/ci-keeper@c12"); assert.equal(c.asked[0]!.cwd, "/work/agents/ci-keeper@c12");
});
test("★ 홈 없이 만들었다는 답이 없으면 판을 띄우지 않는다", async () => {
  const w = world({ made: { container: "c" } }); await assert.rejects(spawnGuestJob(JOB, w.d), /홈 없는/); assert.equal(w.panes.length, 0);
});
test("받은 값의 꼴이 틀리면 브로커에 묻지도 않는다", async () => {
  for (const bad of [{ sessionId: "box-kim-1" }, { sessionId: "job-8-0a1b2c3d" }, { agentKey: "../x" }, { agentKey: "" }, { conversation: "c0" }, { conversation: "x" }, { boot: "" }]) { const w = world(); await assert.rejects(spawnGuestJob({ ...JOB, ...bad }, w.d), JSON.stringify(bad)); assert.equal(w.asked.length, 0); }
  const w = world({ slug: null }); await assert.rejects(spawnGuestJob(JOB, w.d), /붙지 않았습니다/); assert.equal(w.asked.length, 0);
  await assert.rejects(stopGuestJob("box-kim-1"), /꼴이 아니다/, "사람의 세션을 끄는 길이 된다");
});
test("★ 띄우지 못한 까닭에 부트 비밀이 섞이지 않는다", async () => {
  const w = world({ fail: "Command failed: tmux new-session -e LVLY_JOB_BOOT=BOOT-SECRET no space" });
  await assert.rejects(spawnGuestJob(JOB, w.d), (e: Error) => !e.message.includes("BOOT-SECRET") && /no space/.test(e.message));
});
