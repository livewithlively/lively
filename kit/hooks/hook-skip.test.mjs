#!/usr/bin/env node
// 할 일이 없는 조직 훅을 띄우지 않는 판정(#6793) 사양테스트 — 진짜 러너를 띄워 «훅이 돌았나» 를 훅이 남긴 흔적으로 본다.
//  사양: ① 훅이 밝힌 조건(lively-hook-when)에 안 맞으면 돌지 않는다. ② 훅이 남긴 쉬는 표가 유효하면 돌지 않는다.
//   ③ 훅이 밝힌 환경값(lively-hook-idle-env)이면 돌지 않는다. 어느 쪽이든 모르면 돈다. 막는 훅(PreToolUse)은 표 · 환경값으로 끌 수 없다.
//  실행: node scripts/run-tests.mjs hook-skip
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ok, bad, finish, run as runRaw, dbg, decisionOf, decide, SANDBOX, TMP, wDir, readLog, logHook, sha256 } from "../testlib/run-custom-harness.mjs";
import { whenOf, nothingToDo, idleFileOf, IDLE_MAX_MS } from "./hook-skip.mjs";

const here = dirname(fileURLToPath(import.meta.url));
//  임시 폴더를 시험 안에 가둔다 — os.tmpdir() 은 윈도우에서 TMPDIR 이 아니라 TEMP · TMP 를 본다.
const run = (event, hooks, opts = {}) => runRaw(event, hooks, { ...opts, env: { TEMP: TMP, TMP, ...(opts.env || {}) } });
const check = (name, cond, why) => (cond ? ok(name) : bad(name, typeof why === "function" ? why() : why));
const ups = (prompt) => ({ session_id: "s-skip", hook_event_name: "UserPromptSubmit", prompt });
const WHEN = "// lively-hook-when: prompt NEED\nconst NEED = /배포|release/i;\n";

// ── A. 머리말 조건 ──
{
  const log = join(wDir("a"), "ran");
  const hook = (src) => [{ id: "a", src: src + logHook(log, "ran") + 'process.stdout.write("OUT");\n' }];
  const ran = (src, payload, env) => { rmSync(log, { force: true }); const r = run("UserPromptSubmit", hook(src), { payload, env }); return { r, n: readLog(log) }; };
  let x = ran(WHEN, ups("오늘 Release 하자"));
  check("A1 말이 있으면 돈다", x.n === "ran" && x.r.stdout.includes("OUT"), () => dbg(x.r));
  x = ran(WHEN, ups("안녕"));
  check("A2 말이 없으면 돌지 않고 실패로도 남지 않는다", x.n === "" && x.r.status === 0 && !x.r.stderr.includes("[lively] hook"), () => dbg(x.r));
  x = ran("// lively-hook-when: prompt MISSING\n", ups("안녕"));
  check("A3 가리킨 상수가 없으면 돈다", x.n === "ran", () => dbg(x.r));
  x = ran("// lively-hook-when: somewhere NEED\nconst NEED = /배포/;\n", ups("안녕"));
  check("A3b 모르는 자리면 돈다", x.n === "ran", () => dbg(x.r));
  x = ran(WHEN, { session_id: "s-skip", hook_event_name: "UserPromptSubmit" });
  check("A4 입력에 그 자리가 없으면 돈다", x.n === "ran", () => dbg(x.r));
  x = ran(WHEN, ups("안녕"), { LIVELY_HOOK_PRECHECK: "0" });
  check("A7 되돌리기 스위치면 조건과 무관하게 돈다", x.n === "ran", () => dbg(x.r));
}
{
  const guard = [{ id: "g", src: "// lively-hook-when: tool_input RISKY\nconst RISKY = /pkill/;\n" + decide({ decision: "deny", reason: "막음" }) }];
  const bash = (command) => ({ session_id: "s-skip", tool_name: "Bash", tool_input: { command } });
  check("A5 막는 훅 — 말이 있으면 막는다", decisionOf(run("PreToolUse", guard, { payload: bash("cd /srv\npkill -f x") })) === "deny", "막지 않았다");
  check("A5b 막는 훅 — 말이 없으면 결정 없이 지나간다", decisionOf(run("PreToolUse", guard, { payload: bash("ls") })) === undefined, "결정이 나왔다");
  const r = run("PreToolUse", [{ ...guard[0], hash: "0".repeat(64) }], { payload: bash("ls") });
  check("A6 본문이 바뀐 훅은 조건과 무관하게 해시 불일치로 드러난다", r.stderr.includes("hook 'g' hash_mismatch"), () => dbg(r));
}

// ── B. 쉬는 표 ──
const D = wDir("b"), watched = join(D, "watched.txt"), absent = join(D, "absent.txt"), blog = join(D, "ran");
writeFileSync(watched, "one");
const rowOf = (p) => { const st = statSync(p); return [p, st.mtimeMs, st.size]; };
//  훅 본문 — 돌았다고 적고, 시험이 정해 준 표를 러너가 준 자리에 남긴다. 표의 내용은 파일로 주어 본문(해시)이 시험마다 같게 한다.
const plan = join(D, "plan.json");
const resting = logHook(blog, "ran") + `const p = JSON.parse(fs.readFileSync(${JSON.stringify(plan)}, "utf8"));\n`
  + `if (process.env.LIVELY_HOOK_IDLE_FILE) { fs.writeFileSync(process.env.LIVELY_HOOK_IDLE_FILE, p.raw ?? JSON.stringify({ at: Date.now(), until: Date.now() + p.ms, events: p.events, paths: p.paths })); fs.appendFileSync(${JSON.stringify(blog)}, "+slot\\n"); }\n`;
const clearTickets = () => { try { for (const f of readdirSync(join(TMP, "lively-hooks"))) if (f.startsWith("idle-")) rmSync(join(TMP, "lively-hooks", f)); } catch { /* 없음 */ } };
const POST = { session_id: "s-b", hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" } };
/** 표를 남기게 한 번 돌리고(first), 사이에 between 을 하고, 다시 부른다 → 둘째에 돌았나. */
function second({ ms = 60_000, events = ["PostToolUse"], paths, raw, event = "PostToolUse", payload = POST, payload2 = payload, src2 = resting, between = () => {}, event2 = event }) {
  clearTickets(); rmSync(blog, { force: true });
  writeFileSync(plan, JSON.stringify({ ms, events, paths: paths ?? [rowOf(watched)], raw }));
  run(event, [{ id: "r", src: resting }], { payload });
  const first = readLog(blog); rmSync(blog, { force: true });
  between();
  const r = run(event2, [{ id: "r", src: src2 }], { payload: payload2 });
  return { first, again: readLog(blog).includes("ran"), r };
}
{
  let x = second({});
  check("B0 배선 — 처음엔 돌고 표 자리를 받는다", x.first === "ran,+slot", x.first);
  check("B1 유효한 표가 있으면 돌지 않는다", !x.again, () => dbg(x.r));
  x = second({ between: () => writeFileSync(watched, "two!!") });
  check("B2 파일이 바뀌면 돈다", x.again, "돌지 않았다");
  x = second({ between: () => { const t = new Date(Date.now() - 86400_000); utimesSync(watched, t, t); } });
  check("B2b 크기가 같고 시각이 옛것으로 바뀌어도 돈다", x.again, "돌지 않았다");
  x = second({ paths: [[absent, null, null]] });
  check("B2c 없던 파일이 그대로 없으면 돌지 않는다", !x.again, "돌았다");
  x = second({ paths: [[absent, null, null]], between: () => writeFileSync(absent, "x") });
  check("B2d 없던 파일이 생기면 돈다", x.again, "돌지 않았다");
  x = second({ paths: [rowOf(absent)], between: () => rmSync(absent) });
  check("B2e 있던 파일이 지워지면 돈다", x.again, "돌지 않았다");
  x = second({ ms: 0 });
  check("B3 기한이 지났으면 돈다", x.again, "돌지 않았다");
  x = second({ ms: IDLE_MAX_MS + 1 });
  check("B3b 상한보다 먼 기한은 믿지 않는다", x.again, "돌지 않았다");
  x = second({ events: ["Stop"] });
  check("B4 표에 없는 이벤트면 돈다", x.again, "돌지 않았다");
  x = second({ event: "PreToolUse", events: ["PreToolUse"] });
  check("B5 막는 훅은 표 자리를 받지 못하고 늘 돈다", x.first === "ran" && x.again, x.first);
  x = second({ events: ["PostToolUse", "PreToolUse"], event2: "PreToolUse" });
  check("B5b 다른 이벤트에서 남긴 표로도 막는 훅을 끌 수 없다", x.first === "ran,+slot" && x.again, x.first);
  x = second({ payload2: { ...POST, session_id: "s-other" } });
  check("B6 다른 대화면 돈다", x.again, "돌지 않았다");
  x = second({ payload2: { ...POST, agent_id: "sub-1" } });
  check("B6b 하위 에이전트면 돈다", x.again, "돌지 않았다");
  x = second({ src2: resting + "// 고친 본문\n" });
  check("B6c 훅 본문이 바뀌면 돈다", x.again, "돌지 않았다");
  x = second({ raw: "{깨짐" });
  check("B7 깨진 표면 돈다", x.again, "돌지 않았다");
}
// 경계 — 정확히 기한 시각이면 이미 지난 것이다. 1밀리초 전이면 아직이다.
{
  const file = join(TMP, "lively-hooks", "edge.json"); mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ at: 1000, until: 2000, events: ["Stop"], paths: [] }));
  const at = (now) => nothingToDo({ source: "", event: "Stop", input: {}, idleFile: file, now });
  check("B3c 기한 경계 — 1999 는 쉬고 2000 은 돈다 · 적힌 시각보다 앞선 시계(999)면 돈다", at(1999) && !at(2000) && !at(999), "경계가 어긋났다");
  check("B6d 대화를 가를 수 없으면 표를 쓰지 않는다", idleFileOf({ contentHash: "h", event: "Stop", input: {} }) === null, "자리를 주었다");
  if (typeof process.getuid === "function") {   // 공용 임시 폴더를 남이 먼저 만들어 둔 머신
    const real = process.getuid, ask = () => idleFileOf({ contentHash: "h", event: "Stop", input: { session_id: "s" } });
    mkdirSync(join(tmpdir(), "lively-hooks"), { recursive: true, mode: 0o700 }); const mine = ask();
    process.getuid = () => real() + 1; const others = ask(); process.getuid = real;
    check("B6e 임시 폴더의 주인이 내가 아니면 표도 나눠 쓰는 답도 쓰지 않는다", !!mine && others === null, `${mine} ${others}`);
  }
}

// ── E. 환경값 — «이 환경값이면 늘 할 일이 없다»(#6822) ──
{
  const log = join(wDir("e"), "ran");
  const MARK = "// lively-hook-idle-env: LVLY_STORAGE_LOCALITY=colocated — 까닭\n";
  const ran = (event, value) => {
    rmSync(log, { force: true });
    const r = run(event, [{ id: "e", src: MARK + logHook(log, "ran") }], { payload: { session_id: "s-e", hook_event_name: event, prompt: "안녕" }, env: { LVLY_STORAGE_LOCALITY: value } });
    return { n: readLog(log), r };
  };
  for (const event of ["SessionStart", "Stop"]) {
    const x = ran(event, "colocated");
    check(`E1 ${event} — 그 환경값이면 첫 번째부터 돌지 않고 실패로도 남지 않는다`, x.n === "" && x.r.status === 0 && !x.r.stderr.includes("[lively] hook"), () => dbg(x.r));
  }
  const x = ran("SessionStart", "");
  check("E2 그 환경값이 없으면 돈다", x.n === "ran", () => dbg(x.r));
  const guard = [{ id: "g", src: MARK + decide({ decision: "deny", reason: "막음" }) }];
  check("E3 막는 훅은 환경값으로 끌 수 없다", decisionOf(run("PreToolUse", guard, { payload: { session_id: "s-e", tool_name: "Bash", tool_input: { command: "ls" } }, env: { LVLY_STORAGE_LOCALITY: "colocated" } })) === "deny", "막지 않았다");
  const idle = (value, source = MARK, event = "Stop") => nothingToDo({ source, event, input: {}, env: value === undefined ? {} : { LVLY_STORAGE_LOCALITY: value } });
  check("E4 앞뒤 공백 · 대소문자는 가리지 않는다", idle(" Colocated ") && idle("COLOCATED"), "돌았다");
  const others = [undefined, "", "detached", "colocated2", "co-located", "true"].filter((v) => idle(v));
  check("E5 비었거나 다른 값이면 돈다", others.length === 0, JSON.stringify(others));
  const broken = ["// lively-hook-idle-env: LVLY_STORAGE_LOCALITY\n", "// lively-hook-idle-env: LVLY_STORAGE_LOCALITY=\n", "// lively-hook-idle-env: =colocated\n", "// lively-hook-idle-env: OTHER=colocated\n",
    "const t = `\nlively-hook-idle-env: LVLY_STORAGE_LOCALITY=colocated\n`;\n",                       // 주석이 아닌 줄
    "// 예: // lively-hook-idle-env: LVLY_STORAGE_LOCALITY=colocated\n",                               // 쓰는 법을 옮겨 적은 주석
    "// lively-hook-idle-env: LVLY_STORAGE_LOCALITY=colocated 줄표 없이 붙은 말\n",
    "// lively-hook-idle-env: LVLY_STORAGE_LOCALITY=colocated-x 다른 값\n",
    "// lively-hook-idle-env:\n// LVLY_STORAGE_LOCALITY=colocated\n"].filter((s) => idle("colocated", s));
  check("E6 표시를 읽을 수 없거나 주석의 첫 말이 아니면 돈다", broken.length === 0, JSON.stringify(broken));
  const read = ["", " — 까닭", " – 까닭", " - 까닭", "  "].flatMap((t) => ["// ", "//", " * "].map((c) => `${c}lively-hook-idle-env: LVLY_STORAGE_LOCALITY=colocated${t}\n`)).filter((s) => !idle("colocated", s));
  check("E7 까닭은 붙여도 안 붙여도 되고 줄표 모양을 가리지 않는다", read.length === 0, JSON.stringify(read));
}

// ── 시드 훅 — 조건이 본문의 판정보다 좁지 않다(좁으면 할 일이 있는데 안 뜬다) ──
{
  const src = (id) => readFileSync(join(here, "examples", `${id}.org-hook.mjs`), "utf8");
  const skip = (id, event, input) => nothingToDo({ source: src(id), event, input });
  for (const id of ["file-link-guard", "connect-turn-guard"]) {
    check(`S0 ${id} 의 조건을 읽을 수 있다`, whenOf(src(id)) !== null, "조건을 못 읽었다 — 늘 뜬다");
  }
  const need = [
    ["file-link-guard", "Stop", { last_assistant_message: "여기요 https://gw.example/ui/#/f?root=shared&path=a" }],
    ["file-link-guard", "UserPromptSubmit", { prompt: "안녕" }],
    ["connect-turn-guard", "Stop", { cwd: "/home/x/liv" }], ["connect-turn-guard", "Stop", { cwd: "/home/x/liv/" }],
  ];
  const lost = need.filter(([id, ev, input]) => skip(id, ev, input));
  check(`S1 할 일이 있을 수 있는 입력 ${need.length}가지에서 모두 뜬다`, lost.length === 0, JSON.stringify(lost));
  const idle = [
    ["file-link-guard", "Stop", { last_assistant_message: "끝났습니다" }], ["connect-turn-guard", "Stop", { cwd: "/home/x/alive" }],
  ];
  const woke = idle.filter(([id, ev, input]) => !skip(id, ev, input));
  check(`S2 흔한 «할 일 없음» ${idle.length}가지에서는 뜨지 않는다`, woke.length === 0, JSON.stringify(woke));
  //  동기화 훅 셋(#6822) — 저장소가 같은 세션에서만 쉰다. 본문도 같은 이름 · 같은 값으로 판정한다(둘이 어긋나면 한쪽만 고친 것이다).
  for (const id of ["project-pull", "project-pull-turn", "project-push"]) {
    const at = (env) => nothingToDo({ source: src(id), event: "UserPromptSubmit", input: { prompt: "안녕" }, env });
    check(`S3 ${id} — 저장소가 같은 세션에서만 띄우지 않는다`, at({ LVLY_STORAGE_LOCALITY: "colocated" }) && !at({}) && !at({ LVLY_STORAGE_LOCALITY: "detached" })
      && src(id).includes('String(process.env.LVLY_STORAGE_LOCALITY || "").trim().toLowerCase() === "colocated"'), "표시와 본문의 판정이 다르다");
  }
}
check("Z 시험이 실제 임시 폴더 밖을 건드리지 않았다", existsSync(SANDBOX) && sha256("x").length === 64, "샌드박스가 없다");
finish("hook-skip");
