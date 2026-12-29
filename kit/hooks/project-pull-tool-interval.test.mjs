// 자료 받기 훅의 도구 판(project-pull-tool · PostToolUse) 최소 간격 (#6793) — 가짜 게이트웨이 + 진짜 훅 프로세스.
//  실행: node kit/hooks/project-pull-tool-interval.test.mjs
//
//  사양: 도구 판은 마지막으로 받기를 시작한 지 30초가 안 됐으면 게이트웨이에 **한 번도** 묻지 않는다. 30초가 지났으면 묻는다.
//   지시 판(UserPromptSubmit)은 간격과 무관하게 매번 묻는다(모델이 지시를 보기 전에 받아 둬야 한다).
//  왜(2026-12-23 격리 실행 세션 실측): 종전 3초 간격은 «도구 호출마다» 와 같았고(도구 호출 사이가 보통 3초를 넘는다) 받기 한 번이
//   매니페스트 왕복이라 원격 노드 세션에서 도구 호출마다 1초 안팎이 붙었다. 웹에 올린 자료는 다음 지시의 판이 곧바로 받는다.
//  «물었나» 는 가짜 게이트웨이가 받은 요청 수로 단언한다(부작용) — 훅 내부 상태나 문구를 보지 않는다.
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(here, "examples", "project-pull-turn.org-hook.mjs");

let pass = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };

async function startGateway() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    // 붙은 프로젝트가 없다고 답한다 — 이 시험은 «물었나» 만 본다(받을 파일이 없어도 된다).
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ found: false, changed: false, session_id: "s", project_id: null, revision: 0, applied_revision: 0, binding_epoch: 0 }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, hits, base: `http://127.0.0.1:${server.address().port}` };
}

async function runHook(cwd, base, tmp, sid, event) {
  const child = spawn(process.execPath, [HOOK], {
    cwd,
    env: { ...process.env, ...offlineLivelyEnv(), TMPDIR: tmp, TEMP: tmp, TMP: tmp, LIVELY_TOKEN: "test-token", LIVELY_GATEWAY_URL: base, LIVELY_HOME: cwd,
      LIVELY_SESSION_ID: sid, LVLY_STORAGE_LOCALITY: "" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.end(JSON.stringify({ cwd, session_id: sid, hook_event_name: event, tool_name: "Bash" }));
  const code = await new Promise((r) => child.on("exit", r));
  assert.equal(code, 0, `훅은 절대 세션을 막지 않는다(exit 0) — 실제 ${code}`);
}

async function main() {
  const gw = await startGateway();
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "pull-interval-"));
  const tmp = path.join(root, "tmp"); fs.mkdirSync(tmp, { recursive: true });
  const sid = `box-pull-interval-${process.pid}`;
  //  훅이 적는 상태 파일 자리 — 훅과 같은 규칙(os.tmpdir()/lively-hooks/pull-<세션>.state). TMPDIR(윈도우는 TEMP·TMP)로 이 시험 안에 가둔다.
  const state = path.join(tmp, "lively-hooks", `pull-${sid}.state`);
  const lastPullAgo = (ms) => { fs.mkdirSync(path.dirname(state), { recursive: true }); fs.writeFileSync(state, JSON.stringify({ at: Date.now() - ms })); };
  try {
    // 배선: 상태 파일이 없으면 도구 판도 묻는다(fail-open) — 이 줄이 0 이면 가짜 게이트웨이 배선이 죽은 것이다.
    {
      const before = gw.hits.length;
      await runHook(root, gw.base, tmp, sid, "PostToolUse");
      assert.ok(gw.hits.length > before, `상태 파일 없이도 묻지 않았다(배선 확인 실패) hits=${JSON.stringify(gw.hits)}`);
      assert.ok(fs.existsSync(state), "도구 판이 받기를 시작하며 상태 파일을 적지 않았다");
      ok("P0 배선 — 처음엔 도구 판도 게이트웨이에 묻고 시작 시각을 적는다");
    }
    {
      lastPullAgo(29_000);
      const before = gw.hits.length;
      await runHook(root, gw.base, tmp, sid, "PostToolUse");
      assert.equal(gw.hits.length - before, 0, "30초가 안 됐는데 도구 판이 게이트웨이에 물었다");
      ok("P1 마지막 받기 29초 뒤의 도구 판은 게이트웨이에 묻지 않는다");
    }
    {
      lastPullAgo(31_000);
      const before = gw.hits.length;
      await runHook(root, gw.base, tmp, sid, "PostToolUse");
      assert.ok(gw.hits.length - before > 0, "30초가 지났는데 도구 판이 묻지 않았다");
      ok("P2 마지막 받기 31초 뒤의 도구 판은 다시 묻는다");
    }
    {
      lastPullAgo(1_000);
      const before = gw.hits.length;
      await runHook(root, gw.base, tmp, sid, "UserPromptSubmit");
      assert.ok(gw.hits.length - before > 0, "지시 판이 간격에 막혔다 — 모델이 지시를 보기 전에 받아 둬야 한다");
      ok("P3 지시 판은 간격과 무관하게 매번 묻는다");
    }
  } finally {
    gw.server.close();
    await fsp.rm(root, { recursive: true, force: true });
  }
  console.log(`project-pull-tool-interval tests: ${pass} passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
