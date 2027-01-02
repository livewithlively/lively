#!/usr/bin/env node
// 사람 세션 안의 «안쪽 실행» 판정(kit/hooks/nested-run.mjs, #6123) — 값으로 잰다.
//  사양(엣지 표 — 행 하나가 시나리오 하나):
//   N1  사람 세션 박스의 본 Claude(대화형 cli · attended 1)                          → 안쪽 아님
//   N2  ★사람 세션 박스 안의 `claude -p`(sdk-cli)                                      → 안쪽
//   N3  SESSION_ATTENDED=0(진입점 표시 없이)                                            → 안쪽
//   N4  ★사람 세션 박스 안의 `codex exec`(대화 파일 머리 originator codex_exec · 실사고)  → 안쪽
//   N5  본 Codex TUI(originator codex-tui · source cli)                                → 안쪽 아님
//   N6  Codex 대화 파일이 없거나 못 읽거나 session_meta 가 아님 + 계보도 모름               → 안쪽 아님(registry.headless 와 반대 — 본 AI 의 보고를 끊지 않는다)
//   N7  박스가 아님(LIVELY_SESSION_ID 없음 · 꼴이 아님)                                  → 안쪽 아님
//   N8  사람 세션이 아님(task · managed · app — 본 AI 자체가 비대화로 돈다) · 종류 없음    → 안쪽 아님
//   N9  판별 수단이 없는 하네스(cursor · grok …)                                         → 안쪽 아님
//   N10 ★Codex 박스 안의 `codex exec` 첫 훅(대화 파일이 아직 없음) · MCP 프록시(대화 파일을 모름) — 부모 codex 가 exec(e) → 안쪽
//   N11 같은 자리에서 부모 codex 가 본 TUI(하위 명령 없음) · app-server · resume → 안쪽 아님
//   N12 대화 파일이 있으면 그것이 정본 — TUI 대화 파일이면 계보가 exec 라 해도 안쪽 아님 · exec 대화 파일이면 계보를 몰라도 안쪽
//   O1  조직 훅 env: 안쪽이면 LIVELY_SESSION_KIND=nested · LIVELY_RUN_NESTED=1 · 나머지 그대로 / 아니면 같은 객체
//   P1  실행 인자 → codex 하위 명령 표(전역 옵션 값 건너뛰기 · 실행 파일 이름 꼴 · codex 아님 → null)
//   P2  계보 걷기: 처음 만나는 codex 에서 멈춘다(더 바깥 codex 는 안 본다) · 깊이 한도 · 못 읽음 · 자기 자신을 가리키는 부모 → null
//   P3  이 OS 에서 진짜 프로세스의 부모 pid·실행 인자를 읽는다(리눅스 /proc · 맥 ps) — 윈도는 모른다(null)
//   P4  ★진짜 프로세스 계보: argv 가 [codex, exec, --json] 인 부모(bash `exec -a` + node 선적재)가 띄운 자식이 읽으면 "exec" ·
//       부모가 [codex, app-server] 면 "app-server"(실 codex 없이 실 계보 읽기를 잰다 — 맥미니 실측 2026-12-12 의 모양: 훅의 부모 = codex exec)
//   W1  조직 훅의 «사람의 작업 세션» 판정이 kind=human 만 참이다(그래서 nested 면 이름 짓기 · 첫 지시 프로젝트가 비켜선다)
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { nestedRun, positivelyHeadless, orgHookEnv, codexSubcommand, codexAncestorSubcommand, procInfo, unattendedRun } from "./nested-run.mjs";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok  ${name}`); return; }
  fail++; console.error(`FAIL ${name}${detail !== undefined ? " — " + JSON.stringify(detail) : ""}`);
};

const BOX = { LIVELY_SESSION_ID: "box-sangmin-yoon-370e8bc3", LIVELY_SESSION_KIND: "human" };
const claude = (extra) => ({ ...BOX, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1", ...extra });
const meta = (o) => JSON.stringify({ timestamp: "2026-12-11T10:51:06Z", type: "session_meta", payload: { id: "01a264ba-63a2-7ff2-b313-fc4382f80365", ...o } }) + "\n";
const CODEX_PATH = "/Users/lively/.codex/sessions/2026/12/11/rollout-2026-12-11T19-51-06-01a264ba-63a2-7ff2-b313-fc4382f80365.jsonl";
const codexRun = (head, env = BOX, anc = () => null) => nestedRun({ harnessId: "codex", payload: { transcript_path: CODEX_PATH }, env, readHead: () => head, codexAncestor: anc });
const ENOENT = () => { throw new Error("ENOENT"); };

ok(nestedRun({ harnessId: "claude", env: claude() }) === false, "N1 본 Claude(대화형) → 안쪽 아님");
ok(nestedRun({ harnessId: "claude", env: claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0" }) }) === true, "N2 ★`claude -p`(sdk-cli) → 안쪽");
ok(nestedRun({ harnessId: "claude", env: claude({ CLAUDE_CODE_ENTRYPOINT: "", CLAUDE_CODE_SESSION_ATTENDED: "0" }) }) === true, "N3 attended=0 → 안쪽");
ok(codexRun(meta({ originator: "codex_exec", source: "exec" })) === true, "N4 ★`codex exec`(실사고) → 안쪽");
ok(codexRun(meta({ originator: "codex-tui", source: "cli" })) === false, "N5 본 Codex TUI → 안쪽 아님");
ok(codexRun("") === false && nestedRun({ harnessId: "codex", payload: {}, env: BOX, readHead: () => meta({ originator: "codex_exec" }), codexAncestor: () => null }) === false
  && nestedRun({ harnessId: "codex", payload: { transcript_path: CODEX_PATH }, env: BOX, readHead: ENOENT, codexAncestor: () => null }) === false
  && codexRun('{"type":"response_item"}') === false
  && codexRun("", BOX, () => { throw new Error("EPERM"); }) === false,
  "N6 Codex 대화 파일 없음 · 못 읽음 · session_meta 아님 + 계보 모름(못 읽음 포함) → 안쪽 아님");
ok(nestedRun({ harnessId: "codex", payload: { transcript_path: CODEX_PATH }, env: BOX, readHead: ENOENT, codexAncestor: () => "exec" }) === true
  && nestedRun({ harnessId: "codex", payload: { transcript_path: CODEX_PATH }, env: BOX, readHead: ENOENT, codexAncestor: () => "e" }) === true
  && nestedRun({ harnessId: "codex", env: BOX, codexAncestor: () => "exec" }) === true,
  "N10 ★첫 훅(대화 파일 아직 없음) · MCP 프록시(대화 파일 모름) + 부모가 codex exec(e) → 안쪽");
ok(["", "app-server", "resume", "login"].every((sub) => nestedRun({ harnessId: "codex", payload: { transcript_path: CODEX_PATH }, env: BOX, readHead: ENOENT, codexAncestor: () => sub }) === false)
  && nestedRun({ harnessId: "codex", env: { ...BOX, LIVELY_SESSION_KIND: "task" }, codexAncestor: () => "exec" }) === false,
  "N11 부모가 본 TUI · app-server · resume · login → 안쪽 아님 · 사람 세션이 아니면 exec 여도 판정 안 함");
ok(codexRun(meta({ originator: "codex-tui", source: "cli" }), BOX, () => "exec") === false && codexRun(meta({ originator: "codex_exec", source: "exec" }), BOX, () => null) === true,
  "N12 대화 파일이 정본 — TUI 대화 파일이면 계보가 exec 여도 안쪽 아님 · exec 대화 파일이면 계보 몰라도 안쪽");
ok(nestedRun({ harnessId: "claude", env: { ...claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), LIVELY_SESSION_ID: "" } }) === false
  && nestedRun({ harnessId: "claude", env: { ...claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), LIVELY_SESSION_ID: "claude-abc" } }) === false,
  "N7 박스가 아님 → 안쪽 아님");
ok(["task", "managed", "app", ""].every((k) => nestedRun({ harnessId: "claude", env: { ...claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), LIVELY_SESSION_KIND: k } }) === false),
  "N8 사람 세션이 아님 · 종류 없음 → 안쪽 아님");
ok(["cursor", "grok", "antigravity", "opencode", ""].every((h) => nestedRun({ harnessId: h, env: claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }) }) === false)
  && positivelyHeadless("cursor", {}, {}, () => "") === false,
  "N9 판별 수단이 없는 하네스 → 안쪽 아님");

const base = { ...BOX, LIVELY_TOKEN: "t", PATH: "/usr/bin" };
const o = orgHookEnv(base, true);
ok(o.LIVELY_SESSION_KIND === "nested" && o.LIVELY_RUN_NESTED === "1" && o.LIVELY_SESSION_ID === BOX.LIVELY_SESSION_ID && o.LIVELY_TOKEN === "t" && base.LIVELY_SESSION_KIND === "human"
  && orgHookEnv(base, false) === base, "O1 조직 훅 env — 안쪽이면 kind=nested(원본 env 는 그대로) · 아니면 같은 객체", o);

//  W1 — 조직 훅이 «사람의 작업 세션» 을 kind=human 으로만 가른다(nested 면 비켜선다). 기본 조직 훅(서버가 나르는 사본)과 예제 원본 둘 다.
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const humanOnly = /if \(kind\) return kind === \\?"human\\?";/;
const files = ["kit/hooks/examples/session-name-ask.org-hook.mjs", "kit/hooks/examples/project-auto-bind.org-hook.mjs", "src/org/delivery/default-content.ts"];
const miss = files.filter((f) => !humanOnly.test(readFileSync(join(root, f), "utf8")));
ok(miss.length === 0, "W1 이름 짓기 · 첫 지시 프로젝트 훅은 kind=human 만 «사람의 작업 세션» 이다", miss);

//  P1 — 실행 인자 → codex 하위 명령
{
  const table = [
    [["codex", "exec", "--skip-git-repo-check", "셸에서"], "exec"],
    [["/Users/lively/.local/bin/codex", "-c", "model=gpt-5", "exec", "--json"], "exec"],
    [["codex", "-m", "gpt-5", "e", "hi"], "e"],
    [["codex", "--model=gpt-5", "exec"], "exec"],
    [["codex", "--dangerously-bypass-approvals-and-sandbox", "-c", "exec=1"], ""],
    [["codex"], ""],
    [["codex", "--", "exec"], ""],
    [["codex", "resume", "019a"], "resume"],
    [["codex", "app-server"], "app-server"],
    [["codex-aarch64-apple-darwin", "exec"], "exec"],
    [["C:\\tools\\codex.exe", "exec"], "exec"],
    [["node", "/opt/codex/bin/codex.js", "exec"], null],
    [["codexbar", "exec"], null],
    [["/bin/zsh", "-c", "codex exec hi"], null],
    [[], null],
    [null, null],
  ];
  const miss = table.filter(([a, want]) => codexSubcommand(a) !== want).map(([a, want]) => ({ a, want, got: codexSubcommand(a) }));
  ok(miss.length === 0, "P1 실행 인자 → codex 하위 명령(전역 옵션 값 건너뛰기 · 실행 파일 꼴 · codex 아님은 null)", miss);
  //  맥 ps(joined — 공백으로 이어 붙여 경계를 잃은 인자): 실행 파일 바로 다음만 믿는다. 옵션으로 시작하면 모른다(null).
  //   ★ `codex -c 'developer_instructions=always exec tests'` 로 띄운 본 TUI 가 맥에서 [codex, -c, …=always, exec, tests] 로 보여도 안쪽이 아니다(격리 리뷰).
  const J = { joined: true };
  const jt = [
    [["codex", "exec", "--json"], "exec"],
    [["codex", "e", "hi"], "e"],
    [["codex"], ""],
    [["codex", "app-server"], "app-server"],
    [["codex", "-c", "developer_instructions=always", "exec", "tests"], null],
    [["codex", "--no-alt-screen", "--model", "gpt-6.2-sol", "--config", "model_reasoning_effort=high", "--approve-for-me", "-c", "tui.theme=one-half-light", "--no-daemon"], null],
    [["node", "exec"], null],
  ];
  const jmiss = jt.filter(([a, want]) => codexSubcommand(a, J) !== want).map(([a, want]) => ({ a, want, got: codexSubcommand(a, J) }));
  ok(jmiss.length === 0, "P1 ★맥(경계 잃은 인자) — 실행 파일 바로 다음만 믿는다 · 옵션으로 시작하면 모른다(공백 든 설정값 속 exec 를 하위 명령으로 안 본다)", jmiss);
}
//  P2 — 계보 걷기(가짜 프로세스 표)
{
  const T = {
    100: { ppid: 90, args: ["node", "/h/.lively/hooks/work-flag.mjs"] },
    90: { ppid: 80, args: ["codex", "exec", "--json"] },
    80: { ppid: 70, args: ["/bin/zsh", "-c", "codex"] },
    70: { ppid: 1, args: ["codex", "--dangerously-bypass-approvals-and-sandbox"] },
    60: { ppid: 70, args: ["node", "/h/.lively/hooks/work-flag.mjs"] },
    55: { ppid: 54, args: ["sh"] }, 54: { ppid: 53, args: ["sh"] }, 53: { ppid: 52, args: ["sh"] }, 52: { ppid: 1, args: ["codex", "exec"] },
    44: { ppid: 44, args: ["weird"] },
    //  맥에서 본 TUI(옵션으로 시작 — 하위 명령 모름) 위에 더 바깥 codex exec 가 있어도, 처음 만난 codex 에서 멈춘다
    30: { ppid: 20, args: ["node", "/h/.lively/hooks/work-flag.mjs"] },
    20: { ppid: 10, args: ["codex", "-c", "developer_instructions=always", "exec", "tests"], joined: true },
    10: { ppid: 1, args: ["codex", "exec", "--json"], joined: true },
  };
  const info = (pid) => T[pid] || null;
  const r = {
    nested: codexAncestorSubcommand({ pid: 90, info }),        // 훅의 부모 = codex exec
    fromHook: codexAncestorSubcommand({ pid: 100, info }),     // 한 겹 더 아래에서 시작해도 처음 만나는 codex
    mainTui: codexAncestorSubcommand({ pid: 70, info }),       // 본 TUI 의 훅
    mainTuiChild: codexAncestorSubcommand({ pid: 60, info }),
    tooDeep: codexAncestorSubcommand({ pid: 55, info }),       // 세 겹 안에 codex 없음
    unreadable: codexAncestorSubcommand({ pid: 999, info }),
    selfParent: codexAncestorSubcommand({ pid: 44, info }),
    init: codexAncestorSubcommand({ pid: 1, info }),
    macTuiUnknown: codexAncestorSubcommand({ pid: 30, info }),
  };
  ok(r.nested === "exec" && r.fromHook === "exec" && r.mainTui === "" && r.mainTuiChild === "" && r.tooDeep === null && r.unreadable === null
    && r.selfParent === null && r.init === null && r.macTuiUnknown === null,
    "P2 처음 만나는 codex 에서 멈춘다(하위 명령을 몰라도 바깥 codex 로 안 넘어감) · 깊이 한도 · 못 읽음 · 자기 부모 · init → null", r);
}
//  P3 — 이 OS 의 진짜 프로세스(맥은 ps 를 직접 부르는 읽기로 · 리눅스는 /proc 기본 읽기로)
if (process.platform === "darwin" || process.platform === "linux") {
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},20000)", "exec", "--json"], { stdio: "ignore" });
  const run = (cmd, args) => { const x = spawnSync(cmd, args, { encoding: "utf8" }); return x.status === 0 ? x.stdout : ""; };
  //  자식이 exec 를 마칠 때까지 기다린다(그 전엔 /proc 의 인자가 부모 것이다 — 고정 대기 대신 최대 10초 폴링, 격리 리뷰)
  let i = null;
  for (let k = 0; k < 100; k++) {
    i = procInfo(child.pid, process.platform === "darwin" ? { run } : {});
    if (i && i.args.includes("--json")) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  ok(i && i.ppid === process.pid && /node/.test(String(i.args[0]).split(/[\\/]/).pop()) && i.args.includes("exec") && i.args.includes("--json")
    && !!i.joined === (process.platform === "darwin"),
    `P3 진짜 프로세스의 부모 pid·실행 인자를 읽는다(${process.platform} · 맥은 경계 잃음 표시)`, i);
  ok(procInfo(child.pid, { platform: "win32" }) === null && procInfo(0) === null && procInfo(1) === null, "P3 윈도 · 잘못된 pid → null");
} else ok(procInfo(process.pid) === null, "P3 이 OS 는 계보를 모른다 → null");
//  P4 — ★진짜 계보: argv 가 [codex, exec, --json] 인 부모가 띄운 자식이 기본 읽기(맥 ps · 리눅스 /proc)로 읽는다
if (process.platform === "darwin" || process.platform === "linux") {
  const dir = mkdtempSync(join(tmpdir(), "nested-run-p4-"));
  try {
    const parent = join(dir, "fake-codex-parent.cjs");
    const probe = join(dir, "probe.mjs");
    //  NODE_OPTIONS=--require 로 실린다 — argv 가 codex … 인 이 node 가 자식(탐침)을 띄우고, 본 스크립트를 찾기 전에 끝난다.
    writeFileSync(parent, "const { spawnSync } = require('node:child_process');\n"
      + "const env = { ...process.env }; delete env.NODE_OPTIONS;\n"
      + "const r = spawnSync(process.execPath, [process.env.NR_PROBE], { stdio: 'inherit', env });\n"
      + "process.exit(r.status === null ? 1 : r.status);\n");
    writeFileSync(probe, "const m = await import(process.env.NR_MODULE);\nprocess.stdout.write(JSON.stringify(m.codexAncestorSubcommand()));\n");
    const asCodex = (...rest) => {
      const r = spawnSync("bash", ["-c", 'exec -a codex "$0" "$@"', process.execPath, ...rest], {
        encoding: "utf8", timeout: 20000,
        env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", NODE_OPTIONS: `--require ${parent}`,
          NR_PROBE: probe, NR_MODULE: new URL("./nested-run.mjs", import.meta.url).href },
      });
      try { return JSON.parse(r.stdout); } catch { return { raw: r.stdout, err: r.stderr, status: r.status }; }
    };
    const execSub = asCodex("exec", "--json");
    const appSrv = asCodex("app-server");
    ok(execSub === "exec" && appSrv === "app-server", "P4 ★진짜 계보 — 부모 [codex, exec, --json] → exec · [codex, app-server] → app-server", { execSub, appSrv });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// U — 박스 밖에서 AI·스크립트가 띄운 실행(unattendedRun)
{
  const U = (harnessId, env, sub = null, head = "") => unattendedRun({ harnessId, payload: { transcript_path: head ? "/t" : null }, env, readHead: () => head, codexAncestor: () => sub, continuationOf: () => null });
  ok(U("codex", { CLAUDECODE: "1" }, "app-server") === true, "U1 ★Claude 가 띄운 codex app-server(리뷰 플러그인 · 실사고) → 참");
  ok(U("codex", { CLAUDECODE: "1" }, "") === false && U("codex", { CLAUDECODE: "1" }, null) === false, "U2 Claude 가 연 tmux 안의 사람 Codex 화면 · 모름 → 거짓");
  ok(U("codex", {}, "app-server") === false, "U3 Codex 데스크톱 앱(표식 없음) → 거짓");
  ok(U("codex", {}, "exec") === true, "U4 박스 밖 codex exec → 참");
  ok(U("claude", { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }) === true && U("claude", { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDECODE: "1" }) === false, "U5 claude -p → 참 · 대화형 → 거짓");
  ok(U("codex", { ...BOX, CLAUDECODE: "1" }, "app-server") === false, "U6 박스 안은 nestedRun 의 몫 → 거짓");
  ok(codexSubcommand("codex -c a=b app-server".split(" "), { joined: true }) === "app-server" && codexSubcommand("codex -c a=b exec x".split(" "), { joined: true }) === null, "U7 맥 — 옵션 뒤 app-server 는 알아보고 exec 는 종전대로 모름");
  ok(codexSubcommand("codex -c a=b app-server 로그 봐줘".split(" "), { joined: true }) === null, "U8 맥 — 프롬프트 속 낱말은 하위 명령이 아니다");
  //  0.180.0 실측 — 사람이 연 화면의 훅도 공유 데몬 안에서 돌고, 그 env 는 데몬을 처음 띄운 셸의 것이다.
  const DAEMON = "codex app-server --listen unix:// --analytics-default-enabled --managed-daemon".split(" ");
  const meta = (originator) => JSON.stringify({ type: "session_meta", payload: { originator, source: "vscode" } });
  ok([false, true].every((joined) => codexSubcommand(DAEMON, { joined }) === "daemon" && codexSubcommand(["codex", "app-server"], { joined }) === "app-server"), "U9 공유 데몬과 따로 띄운 app-server 를 가른다(리눅스 · 맥)");
  ok(U("codex", { CLAUDECODE: "1" }, "daemon") === false, "U10 ★사람이 연 Codex 화면인데 데몬을 Claude 의 셸이 처음 띄웠다 → 거짓");
  ok(U("codex", { CLAUDECODE: "1" }, "app-server", meta("codex-tui")) === false, "U11 화면에서 연 대화(originator codex-tui)는 어느 서버에서 돌든 사람 세션 → 거짓");
  ok(U("codex", { CLAUDECODE: "1" }, "app-server", meta("Claude Code")) === true, "U12 Claude 의 Codex 플러그인이 연 대화 → 참");
}

console.log(`\nnested-run tests: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
if (fail) process.exit(1);
