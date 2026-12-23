// 게스트(#6707)의 정지 규칙 — 세션이 컨테이너 안에 있으면 이 프로세스의 표로 판정하지 않고 그 안을 묻는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-stop-container-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
//  중계 둘을 흉내 낸다. tmux 는 «판의 첫 프로세스는 28번», 컨테이너의 ps 는 세션마다 다른 표를 준다.
const tmuxAt = path.join(dir, "tmux.cjs"), execAt = path.join(dir, "exec.cjs");
fs.writeFileSync(tmuxAt, `const a=process.argv.slice(2);const t=a[a.indexOf("-t")+1];if(!a.includes("list-panes")||a.includes("-a")){process.stderr.write("그 세션의 tmux 에 닿지 않는다");process.exit(1)}if(t==="box-gone")process.exit(1);console.log("28")`);
fs.writeFileSync(execAt, `const sid=process.argv.find(x=>/^box-/.test(x));const t={"box-quiet":"28 1 28 -1 100 28 bash\\n30 28 30 -1 9000 28 claude\\n","box-busy":"28 1 28 -1 100 28 bash\\n30 28 30 -1 9000 28 claude\\n41 30 41 -1 500 41 node server.js\\n"}[sid];if(!t){process.exit(1)}process.stdout.write(t)`);
process.env.LIVELY_TMUX_EXEC = `${process.execPath} ${tmuxAt}`;
process.env.LIVELY_SESSION_EXEC = `${process.execPath} ${execAt}`;
const { runStopStep } = await import("./stop-step.js");

test("도는 작업이 있는 세션 · 쉬는 세션 · 물을 수 없는 세션을 가른다", async () => {
  assert.deepEqual(await runStopStep({ step: "jobs", ids: ["box-quiet", "box-busy", "box-gone"] }), { jobs: ["box-busy"], unknown: ["box-gone"] });
});
test("컨테이너 안의 화면은 웹이 붙인 것뿐이라 «직접 붙은 사람» 으로 세지 않는다", async () => { assert.deepEqual(await runStopStep({ step: "viewers", ids: ["box-quiet"] }), { local: {} }); });
