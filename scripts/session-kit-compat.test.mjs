// 설치 프로그램과 실행기가 같은 설정을 보는지 실제 발행물 모양으로 확인한다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv, sandboxEnv } from "../kit/testlib/os-sandbox.mjs";
import { sessionKitReady } from "../dist/terminal/member-kit-seed.js";
import { prepareSessionHome, sessionHarnessHome } from "../dist/terminal/session-harness-home.js";

const tmp = mkdtempSync(join(tmpdir(), "session-kit-"));
const home = join(tmp, "home"), bundle = join(tmp, "bundle");
const profile = harness => join(home, ".lively", "profiles", "사용자 둘", harness);
const install = harness => execFileSync(process.execPath, [
  join(bundle, "setup", "user-install.mjs"), "--clone-root", bundle,
  ...(harness ? ["--harness", harness] : ["--no-harness"]),
], {
  env: { ...sandboxEnv({ home, tmp }), ...offlineLivelyEnv(), PATH: process.env.PATH,
    LIVELY_HOST_EFFECTS_TEST_MODE:"sandbox", LIVELY_HOME:home, CODEX_HOME:profile("codex"), CLAUDE_CONFIG_DIR:profile("claude") },
  stdio:"ignore", timeout:60000,
});
const events = ["SessionStart","SessionEnd","PreToolUse","PostToolUse","UserPromptSubmit","Stop","SubagentStop","PreCompact","PostCompact","Notification"];
const ready = (harness, source = profile(harness)) => sessionKitReady(home,null,{ harness,source,scope:{ requiredEvents:events } });

try {
  mkdirSync(home);
  const kit = fileURLToPath(new URL("../kit/", import.meta.url));
  for (const file of ["setup","cli","hooks"]) {
    cpSync(join(kit,file), file === "hooks" ? join(bundle,".claude","hooks") : join(bundle,file), {recursive:true});
  }
  install();
  for (const key of ["claude","codex"]) assert.equal(await ready(key), false, "공용 파일만 설치한 상태");
  install("codex");
  assert.equal(await ready("codex"), true, "코덱스 프로필을 설치했다");
  assert.equal(await ready("claude"), false, "코덱스에만 연결한 설치본이다");
  install("claude");
  const flag = join(home, ".lively","hooks","work-flag.mjs");
  const installed = readFileSync(flag);
  writeFileSync(flag, "// 이전 판은 실행별 종료 보고 번호를 보내지 않는다.\n");
  for (const key of ["claude","codex"]) assert.equal(await ready(key), false, "오래된 종료 보고 파일을 거절한다");
  writeFileSync(flag, installed);
  for (const harness of ["claude","codex"]) {
    const source = profile(harness);
    assert.equal(await ready(harness), true, harness + " 실제 실행 프로필에 연결했다");
    assert.equal(await ready(harness,join(home,"."+harness)), false, "다른 프로필의 설정을 쓰지 않는다");
    const view = sessionHarnessHome({ home,harness,profile:source,scope:{ activeHookIds:[] } });
    const release = await prepareSessionHome(view,null);
    try {
      assert.equal(await ready(harness,view.dir), true, "실행 사본에서도 같은 훅을 쓴다");
      const file = join(source,harness === "codex" ? "config.toml" : "settings.json");
      writeFileSync(file,readFileSync(file,"utf8").replaceAll("run-custom.mjs","old-runner.mjs"));
      assert.equal(await ready(harness,source), false, "다른 경로로 바뀐 설정을 거절한다");
      assert.equal(await ready(harness,view.dir), true, "이미 연 대화의 설정은 유지한다");
    } finally { await release(); }
  }
  console.log("사용자별 설치본 및 대화별 설정 16건 통과");
} finally {
  rmSync(tmp,{recursive:true,force:true});
}
