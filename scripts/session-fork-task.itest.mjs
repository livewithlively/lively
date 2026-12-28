// #6520 전용 시험 프로젝트에서 대화가 있는 진행 중 세션을 준비한다.
// 원본 시험 태스크를 완료 처리하며 복제본 두 개를 만든다.
// QA_URL, QA_TOKEN 환경변수를 설정하고 node scripts/session-fork-task.itest.mjs <프로젝트 번호> <시험 세션 ID>
import assert from "node:assert/strict";

const [project, source] = process.argv.slice(2);
const { QA_URL, QA_TOKEN } = process.env;
assert.ok(QA_URL && QA_TOKEN && /^\d+$/.test(project) && source);
async function api(path, data) {
  const response = await fetch(new URL("/api/ui/" + path, QA_URL), {
    headers: { Authorization: "Bearer " + QA_TOKEN, "Content-Type": "application/json" },
    method: data ? "POST" : "GET", body: JSON.stringify(data),
  });
  assert.ok(response.ok, path + " HTTP " + response.status);
  return response.json();
}

async function task(session) {
  const { tasks } = await api(`v6/projects/${project}/sessions/${encodeURIComponent(session)}/tasks`);
  assert.equal(tasks.length, 1);
  assert.ok(tasks[0].current && tasks[0].id > 0);
  return tasks[0];
}

const original = await task(source);
assert.equal(original.status, "in_progress");
const seen = new Set([original.id]);
for (const status of ["in_progress", "done"]) {
  if (status === "done") {
    await api(`v6/tasks/${original.id}/status`, { status, reason: "세션 복제 회귀시험" });
  }
  const before = await task(source);
  assert.equal(before.id, original.id);
  assert.equal(before.status, status);
  const { session } = await api(`terminal/sessions/${encodeURIComponent(source)}/fork`, {});
  const copy = await task(session.id);
  assert.equal(copy.status, "in_progress");
  assert.ok(!seen.has(copy.id));
  seen.add(copy.id);
  assert.deepEqual(await task(source), before);
  console.log(status, original.id, "→", copy.id);
}
