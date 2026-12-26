#!/usr/bin/env node
// lively run 의 프로젝트 인자 전달, 하네스 실행과 컴퓨터별 실행 모드를 검증한다.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOKEN, createLivelyCliFixture } from "../testlib/lively-cli-fixture.mjs";
import { writeStubBin } from "../testlib/os-sandbox.mjs";

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const check = (n, cond, why) => (cond ? ok(n) : bad(n, why || "조건 불만족"));

const { GW, lively, makeBundle, newHome, serving, close } = await createLivelyCliFixture();
try {
  serving.body = makeBundle("v-aaa");
  const H = newHome("installed");
  const login = await lively(H, ["login", "--gateway", GW, "--token", TOKEN]);
  assert.equal(login.code, 0, "실행 시험의 가짜 게이트웨이에 로그인해야 한다");
  const install = await lively(H, ["install"]);
  assert.equal(install.code, 0, "실행에 쓸 키트를 가짜 게이트웨이에서 설치해야 한다");

  // ⑮ run — 인자를 work.mjs 로 **원형** 전달(--harness 등이 CLI 옵션과 겹쳐도 삼키지 않는다).
  {
    const work = join(H.home, ".lively", "work.mjs");
    writeFileSync(work, "#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)));\n");
    chmodSync(work, 0o755);
    const r = await lively(H, ["run", "864", "--harness", "codex", "--auto-approve", "--repos", "eyJhIjoxfQ=="]);
    check("⑮ run — 인자 원형 전달(--harness 를 CLI 가 가로채지 않는다)",
      r.out.trim() === JSON.stringify(["864", "--harness", "codex", "--auto-approve", "--repos", "eyJhIjoxfQ=="]),
      r.out.trim());
  }
  // ⑮ run — 프로젝트# **없으면 하네스 바로 실행**(#1007+, 사용자 요청) + 모드 플래그가 세션 env 주입. --harness 로 하네스 지정.
  {
    // 하네스는 **PATH 에서 이름으로** 찾게 한다 — 윈도우의 has() 는 `where <이름>` 이라 절대경로를 못 받고,
    //  스폰도 .cmd 셰임을 PATHEXT 로 해석해야 한다(#1510). 그래서 스텁 bin 에 심고 이름만 넘긴다.
    const fakeH = "fake-harness";
    writeStubBin(H.bin, "fake-harness",
      "process.stdout.write('HARNESS['+process.argv.slice(2).join(',')+'] MODE='+(process.env.LIVELY_MODE||'')+' RO='+(process.env.LIVELY_READONLY||'')+' INC='+(process.env.LIVELY_INCOGNITO||'')+' OFF='+(process.env.LIVELY_OFF||''));");
    const r = await lively(H, ["run", "--readonly", "--harness", fakeH, "hello"]);
    check("⑮ run — 프로젝트# 없으면 하네스 직접 실행 + 모드 플래그는 인자에서 소비(하네스엔 hello 만)",
      r.out.includes("HARNESS[hello]") && r.out.includes("MODE=readonly") && r.out.includes("RO=1"), r.out.trim());
    const r2 = await lively(H, ["run", "--incognito", "--harness", fakeH]);
    check("⑮ run --incognito → LIVELY_MODE=incognito + 전이기 INC=1 + LIVELY_OFF=1 세션 env 주입",
      r2.out.includes("MODE=incognito") && r2.out.includes("INC=1") && r2.out.includes("OFF=1"), r2.out.trim());
  }
  // ⑮-b 웹의 컴퓨터별 기본 연결 상태 → 다음 lively run preflight 에서 반영(#1869).
  //  각 행은 /private/tmp/lively-1869-spec.md 의 입력 조합 한 행과 대응한다. 하네스 스텁의 env 가 부작용 관측점.
  {
    const modeRun = async (name, { local = "normal", remote = null, flag = null, status = 200, machine = true } = {}) => {
      const h = newHome("mode-" + name);
      const lv = join(h.home, ".lively"); mkdirSync(lv, { recursive: true });
      writeFileSync(join(lv, "gateway-url"), GW + "\n"); writeFileSync(join(lv, "token"), TOKEN + "\n");
      writeFileSync(join(lv, "mode"), local + "\n");
      if (machine) writeFileSync(join(lv, "machine-id"), "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee\n");
      writeStubBin(h.bin, "fake-mode-harness",
        "process.stdout.write('MODE='+(process.env.LIVELY_MODE||'normal')+' OFF='+(process.env.LIVELY_OFF||''));");
      serving.localMode = remote == null ? null : { mode: remote, updated_at: new Date().toISOString() };
      serving.localModeStatus = status; serving.localModeQueries = [];
      const args = ["run", ...(flag ? [flag] : []), "--harness", "fake-mode-harness"];
      const result = await lively(h, args);
      return { h, out: result.out, saved: readFileSync(join(lv, "mode"), "utf8").trim(), queries: [...serving.localModeQueries] };
    };
    const r1 = await modeRun("remote-readonly", { remote: "readonly" });
    check("⑮-b1 웹 기본값 readonly → readonly 실행", r1.out.includes("MODE=readonly"), r1.out);
    const r2 = await modeRun("reactivate", { local: "incognito", remote: "normal" });
    check("⑮-b2 로컬 incognito 여도 웹에서 normal 로 다시 켬", r2.out.includes("MODE=normal") && !r2.out.includes("OFF=1") && r2.saved === "normal", r2.out);
    const r3 = await modeRun("explicit", { remote: "incognito", flag: "--normal" });
    check("⑮-b3 이번 실행 --normal 은 웹 incognito 보다 우선", r3.out.includes("MODE=normal") && !r3.out.includes("OFF=1"), r3.out);
    const r4 = await modeRun("absent", { local: "readonly", remote: null });
    check("⑮-b4 웹 명시값 부재 → 로컬 readonly 유지", r4.out.includes("MODE=readonly") && r4.saved === "readonly", r4.out);
    const r5 = await modeRun("offline", { local: "incognito", remote: "normal", status: 500 });
    check("⑮-b5 서버 미도달 → 로컬 incognito 유지", r5.out.includes("MODE=incognito") && r5.out.includes("OFF=1") && r5.saved === "incognito", r5.out);
    const r6 = await modeRun("invalid", { local: "normal", remote: "mystery" });
    check("⑮-b6 웹 잡값 → 로컬 normal 유지", r6.out.includes("MODE=normal") && r6.saved === "normal", r6.out);
    const r7 = await modeRun("new-machine", { remote: "readonly", machine: false });
    check("⑮-b7 machine-id 최초 부재 → 생성 후 웹 기본값 적용", r7.out.includes("MODE=readonly")
      && existsSync(join(r7.h.home, ".lively", "machine-id")) && r7.queries.some((q) => q.includes("machine_id=")), r7.out);
    const r8 = await modeRun("normal-boundary", { local: "readonly", remote: "normal" });
    check("⑮-b8 웹 normal 경계값도 유효", r8.out.includes("MODE=normal") && r8.saved === "normal", r8.out);
    const r9 = await modeRun("explicit-incognito", { remote: "readonly", flag: "--incognito" });
    check("⑮-b9 이번 실행 --incognito 는 서버 기본값 조회도 하지 않음", r9.out.includes("MODE=incognito")
      && r9.out.includes("OFF=1") && r9.queries.length === 0, `queries=${JSON.stringify(r9.queries)} ${r9.out}`);
    serving.localMode = null; serving.localModeStatus = 200; serving.localModeQueries = [];
  }
  {
    const r = await lively(H, ["run", "--harness", "definitely-not-real-xyz-123"], { expectFail: true });
    check("⑮ run — 없는 하네스면 usage(exit 2)", r.code === 2, `code=${r.code}`);
  }
} finally {
  close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
