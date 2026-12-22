import { strict as assert } from "node:assert";
import test from "node:test";
import { deliverPromptToNode } from "./deliver-prompt.js";
import { sessionMetaCmds, sessionWindowCmds } from "./session-meta-heal.js";
import { chunkTmuxCommands, tmuxBatchPlan } from "./tmux-exec.js";

const id = "box-test-12345678";
const bin = "C:\\Program Files\\psmux\\PSMUX.EXE";
const project = {
  owner: "test", label: "검토; 두 번째", harness: "codex", kind: "human",
  dir: "C:\\work space\\project\\123", autoApprove: false, flags: { "--model": "test" },
  invites: [], projectId: 123,
};

for (const runtime of ["terminal", "app-server"]) {
  test("psmux가 코덱스 설정을 빠짐없이 받아 첫 입력과 후속 입력을 같은 곳에 보낸다 (" + runtime + ")", async () => {
    const commands = sessionMetaCmds(id, { ...project, runtime });
    const calls = tmuxBatchPlan(commands, bin);
    assert.equal(commands.length, 11);
    assert.deepEqual(calls, commands);
    const options = new Map(calls.map(argv => [argv[3], argv[4]]));
    assert.equal(options.get("@box_runtime"), runtime);
    assert.equal(options.get("@box_dir"), project.dir);
    assert.equal(options.get("@box_label"), project.label);
    const sent: string[] = [];
    for (let i = 0; i < 2; i++) {
      await deliverPromptToNode({ harness: options.get("@box_harness")!, stamp: options.get("@box_runtime"), env: {} }, {
        inject: async () => { sent.push("terminal"); },
        chatSend: async () => { sent.push("app-server"); return { ok: true }; },
      });
    }
    assert.deepEqual(sent, [runtime, runtime]);
  });
}

test("코덱스가 목록에 나타나는 순간에는 이미 실행 방식이 정해져 있다", () => {
  const calls = tmuxBatchPlan(sessionMetaCmds(id, { ...project, runtime: "terminal" }), bin);
  const keys = calls.map(argv => argv[3]);
  assert.ok(keys.includes("@box_runtime"));
  assert.ok(keys.indexOf("@box_runtime") < keys.indexOf("@box_harness"));
});

test("psmux에서 실행 방식을 모르면 추측하지 않고 창 설정도 하나씩 보낸다", () => {
  const commands = [...sessionMetaCmds(id, project), ...sessionWindowCmds(id, { restrictRead: true })];
  const calls = tmuxBatchPlan(commands, "psmux");
  assert.deepEqual(calls, commands);
  assert.ok(!calls.some(argv => argv.includes("@box_runtime")));
});

test("psmux는 빈 명령은 건너뛰고 한두 개도 각각 보낸다", () => {
  const opt = ["set-option", "-t", id, "@box_label", "a;b"];
  assert.deepEqual(tmuxBatchPlan([[]], bin), []);
  assert.deepEqual(tmuxBatchPlan([opt], bin), [opt]);
  assert.deepEqual(tmuxBatchPlan([opt, [], opt], bin), [opt, opt]);
});

test("일반 tmux는 같은 세션의 설정을 기존 상한으로 묶는다", () => {
  const commands = sessionMetaCmds(id, { ...project, runtime: "terminal" });
  const calls = tmuxBatchPlan(commands, "/usr/bin/tmux");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls, chunkTmuxCommands(commands));
});
