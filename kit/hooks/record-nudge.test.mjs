#!/usr/bin/env node
// 기록 넛지 결정표(#4219) — 오프라인·fs-only(샌드박스 HOME/TMPDIR, 실제 ~/.lively·/tmp 무접촉).
//  실행: node kit/hooks/record-nudge.test.mjs  (npm test 체인에 포함)
//  fail-first: RN_HOOKS_DIR=<수정 전 kit/hooks 사본> node kit/hooks/record-nudge.test.mjs → 새 행위 행이 빨간불이어야 한다.
//
//  왜 이 테스트가 있나: 세션 주입 기록 규칙(#4220 — Claude Code 대화형은 보고 직전 고정 한 줄로 기록 전용 fork)만으로는 모델이 습관대로
//   한 건씩 인라인으로 기록한다.
//   훅이 결정적 신호로 교정한다 — 단, 스킬이 권하는 동작(1,000자 미만 인라인·fork 안의 기록·헤드리스의 인라인)에는
//   절대 넛지하지 않아야 한다. 틀린 넛지는 모델을 스킬 반대 방향으로 민다.
//  고정하는 불변식(행 번호 = 사양 엣지 표):
//   E  교정 넛지 — 메인·대화형·fork 가 있는 하네스에서, 넘길 대상 툴의 인자 JSON 글자가 **한 턴 합계** 1,000자를 처음 넘을 때 1회.
//      턴 시작에 합계를 지운다 · 턴당 1회 · 세션당 2회 · fork(agent_id)·생성 툴·읽기 툴·헤드리스·기계 세션·fork 없는 하네스는 무발화.
//      병렬 툴콜의 훅이 겹쳐도 합이 유실되지 않고 한 번만 낸다 · 같은 호출이 두 번 보고돼도 두 번 세지 않는다.
//   C  압축 넛지 — 미기록 작업(.lively 세션 · .worked 가 .writeback 보다 나중 · 기록 fork 진행 중 아님)이 있을 때만:
//      claude PreCompact = 평문(압축 요약 지시문) · SessionStart(source=compact) = additionalContext(claude·codex).
//  페이로드 형태: claude 2.1.285 실측(agent_id·tool_use_id, CLAUDE_CODE_ENTRYPOINT=cli/sdk-cli · SESSION_ATTENDED=1/0),
//   codex 0.154.0 코드(hooks/src/schema.rs — turn_id·agent_id·tool_use_id·transcript_path) + 대화 파일 첫 줄 실측(originator·source).
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";   // HOME/TMPDIR 만으론 윈도우 격리가 안 된다(#1510)
import { RECORD_FORK_PROMPT, RECORD_FORK_CALL, RECORD_FORK_CALL_CODEX, COMPACT_ONCE_MS, recordModeHint } from "./record-nudge.mjs";   // 고정 지시문·호출 — 넛지가 가리키는 호출의 계약 · 압축 1회 창

const HERE = join(fileURLToPath(import.meta.url), "..");
const HOOKS = process.env.RN_HOOKS_DIR || HERE;
const WF = join(HOOKS, "work-flag.mjs");
const SANDBOX = mkdtempSync(join(tmpdir(), "record-nudge-test-"));
const HOME = join(SANDBOX, "home");
const TMP = join(SANDBOX, "tmp");
const FLAG_DIR = join(TMP, "lively-hooks");   // 훅이 플래그를 두는 곳(tmpdir()/lively-hooks — TMPDIR 로 리다이렉트)
mkdirSync(join(HOME, ".lively"), { recursive: true });
mkdirSync(FLAG_DIR, { recursive: true });

let pass = 0, fail = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const bad = (name, why) => { fail++; console.error(`FAIL ${name} — ${why}`); };
const check = (name, cond, why) => (cond ? ok(name) : bad(name, why));

// 하네스가 훅에 물려주는 env 는 케이스가 정한다(이 테스트를 claude 세션 안에서 돌려도 대화형 표지가 새지 않게 비운다).
const env = (extra = {}, tmp = TMP) => ({
  ...process.env, ...sandboxEnv({ home: HOME, tmp }), LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", LIVELY_MODE: "",
  CLAUDE_CODE_ENTRYPOINT: "", CLAUDE_CODE_SESSION_ATTENDED: "", ...extra,
});
// 시계 못박기 — now 를 주면 자식 node 의 Date.now 를 그 값으로 고정한다(훅보다 먼저 --import 로 싣는다). 분 경계·몇 분 뒤 같은
//  시각 조건을 벽시계 운에 맡기지 않고 매번 같게 재현한다.
const CLOCK = "data:text/javascript," + encodeURIComponent("const t=Number(process.env.RN_NOW_MS);if(t>0)Date.now=()=>t;");
function run(payload, { harness = "claude", extra = {}, tmp, now } = {}) {
  const args = now ? ["--import", CLOCK, WF] : [WF];
  const clock = now ? { RN_NOW_MS: String(now) } : {};
  return execFileSync(process.execPath, args, { input: JSON.stringify(payload), env: env({ LIVELY_HARNESS: harness, ...extra, ...clock }, tmp), encoding: "utf8" });
}
function runAsync(payload, { harness = "claude", extra = {} } = {}) {
  return new Promise((resolve) => {
    const cp = execFile(process.execPath, [WF], { env: env({ LIVELY_HARNESS: harness, ...extra }), encoding: "utf8" }, (_e, out) => resolve(out || ""));
    cp.stdin.end(JSON.stringify(payload));
  });
}
// 훅 출력에서 {hookEventName, additionalContext} 를 꺼낸다(JSON 봉투가 아니면 null).
const envelope = (out) => {
  for (const line of String(out).split("\n")) {
    try { const h = JSON.parse(line)?.hookSpecificOutput; if (h?.additionalContext) return h; } catch { /* 평문 */ }
  }
  return null;
};
const contextOf = (out) => envelope(out)?.additionalContext || "";
// 교정 넛지 = PostToolUse 봉투의 additionalContext 가 기록 전용 fork 의 **고정 지시문 전문**을 담는다(가이드와 같은 문장이 계약이다).
const nudged = (out) => envelope(out)?.hookEventName === "PostToolUse" && contextOf(out).includes(RECORD_FORK_PROMPT);

let n = 0;
const newSid = () => `rn${++n}`;
const flag = (sid, f) => join(FLAG_DIR, `${sid}.${f}`);
// 인자 JSON 글자 수가 **정확히** len 인 tool_input — {"t":"xxx…"} = 8 + 본문 길이.
const inputOfLen = (len) => ({ t: "x".repeat(len - 8) });
let tu = 0;
// 라이블리 쓰기 PostToolUse(메인 기본). payload 로 필드를 덮거나 지운다(undefined 는 JSON 에서 빠진다).
const write = (sid, len, { tool = "knowledge_save", harness = "claude", extra = {}, payload = {}, tmp } = {}) => {
  const prefix = harness === "opencode" ? "lively_" : "mcp__lively__";
  return run({
    session_id: sid, hook_event_name: "PostToolUse", tool_name: prefix + tool, tool_use_id: `toolu_${++tu}`,
    tool_input: inputOfLen(len), tool_response: { ok: true }, ...payload,
  }, { harness, extra, tmp });
};
const prompt = (sid, payload = {}, harness = "claude") => run({ session_id: sid, hook_event_name: "UserPromptSubmit", prompt: "다음 일", ...payload }, { harness });
const inlineFiles = (sid) => readdirSync(FLAG_DIR).filter((f) => f.startsWith(`${sid}.inline-write.`)).length;

// ── E. 교정 넛지 ──────────────────────────────────────────────────────────
{
  const out = write(newSid(), 1200);
  check("E1 메인이 한 번에 1,200자 → PostToolUse 봉투로 넛지", nudged(out), `out=${out.slice(0, 200)}`);
}
{
  const sid = newSid();
  const a = write(sid, 600), b = write(sid, 600);
  check("E2 600+600 — 한 턴 합계가 넘는 순간(두 번째)에 넛지", !nudged(a) && nudged(b), `a=${nudged(a)} b=${nudged(b)}`);
}
check("E3 경계 — 정확히 1,000자면 넛지", nudged(write(newSid(), 1000)), "무발화");
check("E4 경계 — 999자면 무발화", !nudged(write(newSid(), 999)), "넛지함");
{
  const sid = newSid();
  const f = write(sid, 2000, { payload: { agent_id: "a1", agent_type: "fork" } });
  const m = write(sid, 500);
  check("E5 fork(agent_id) 의 2,000자는 무발화이고 메인 합계에도 안 들어간다", !nudged(f) && !nudged(m), `fork=${nudged(f)} main=${nudged(m)}`);
}
{
  const sid = newSid();
  const a = write(sid, 800); prompt(sid); const b = write(sid, 800);
  check("E6 턴 시작(UserPromptSubmit)에 합계를 지운다 — 800 / 800 은 무발화", !nudged(a) && !nudged(b) && inlineFiles(sid) === 1, `a=${nudged(a)} b=${nudged(b)} files=${inlineFiles(sid)}`);
}
{
  const sid = newSid();
  const a = write(sid, 1200), b = write(sid, 2000);
  check("E7 한 턴에 한 번만", nudged(a) && !nudged(b), `a=${nudged(a)} b=${nudged(b)}`);
}
{
  const sid = newSid();
  const r = [];
  for (let t = 0; t < 3; t++) { prompt(sid); r.push(nudged(write(sid, 1500))); }
  check("E8 세션당 2회까지(세 번째 턴은 무발화)", r[0] && r[1] && !r[2], JSON.stringify(r));
}
{
  const sid = newSid();
  const outs = [write(sid, 2000, { tool: "task_create_v6" }), write(sid, 2000, { tool: "project_create_v6" }), write(sid, 2000, { tool: "knowledge_get" })];
  check("E9 생성 툴(id 가 곧바로 필요 — 메인 몫)·읽기 툴은 세지 않는다", !outs.some(nudged) && inlineFiles(sid) === 0, `files=${inlineFiles(sid)}`);
}
for (const tool of ["project_update_v6", "task_update_v6", "task_comment_v6", "activity_log"]) {
  check(`E10 넘길 대상 ${tool} 1,200자 → 넛지`, nudged(write(newSid(), 1200, { tool })), "무발화");
}
{
  const a = write(newSid(), 1500, { extra: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0" } });
  const b = write(newSid(), 1500, { extra: { CLAUDE_CODE_SESSION_ATTENDED: "0" } });
  const c = write(newSid(), 1500, { extra: { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1" } });
  check("E11 claude 헤드리스(-p: sdk-cli·ATTENDED 0)는 무발화, 대화형(cli·1)은 발화", !nudged(a) && !nudged(b) && nudged(c), `sdk=${nudged(a)} att0=${nudged(b)} cli=${nudged(c)}`);
}
// codex 대화 파일 첫 줄(session_meta) — 0.154.0 실측 모양(첫 줄이 18KB 안팎이라 뒤를 길게 채운다). 0.172.0 도 같은 키(앞 1KB 안 — #6302 실측).
const rollout = (originator, source, cli = "0.154.0", version) => {
  const p = join(SANDBOX, `rollout-${originator}-${++n}.jsonl`);
  writeFileSync(p, JSON.stringify({ timestamp: "2026-09-30T00:00:00Z", ordinal: 0, type: "session_meta", payload: { session_id: "x", originator, cli_version: cli, source, base_instructions: { text: "…".repeat(6000) }, multi_agent_version: version } }) + "\n");
  return p;
};
// codex 모델 목록(<CODEX_HOME>/models_cache.json) — 0.172.0 실측 모양의 축약. 모델마다 multi_agent_version 이 v1/v2 를 정한다.
const writeModels = (dir, models) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "models_cache.json"), JSON.stringify({ fetched_at: "2026-12-15T00:00:00Z", client_version: "0.172.0", models }));
};
writeModels(join(HOME, ".codex"), [
  { slug: "gpt-6.1-sol", multi_agent_version: "v2", visibility: "list" },
  { slug: "gpt-5.6-luna", multi_agent_version: "v1", visibility: "list" },
]);
// 0.172 v2 세션의 PostToolUse 모양 — payload.model 이 실린다(실측 #6302).
const cdx = (cli, model = "gpt-6.1-sol", extra = {}) => ({ turn_id: "t1", model, transcript_path: rollout("codex-tui", "cli", cli), ...extra });
{
  const out = write(newSid(), 1500, { harness: "codex", payload: { turn_id: "t1", transcript_path: rollout("codex-tui", "cli") } });
  check("E12 codex 0.154 TUI 메인은 1,500자여도 무발화 — 0.163 전 fork 는 툴 결과를 못 물려받아 규칙이 «메인이 바로 쓴다»다", envelope(out) === null, contextOf(out).slice(0, 200));
  const cl = write(newSid(), 1500);
  check("E12b claude 넛지는 fork 호출 모양(subagent_type fork · 이름 머리 기록:)을 그대로 담는다", nudged(cl) && contextOf(cl).includes('subagent_type:"fork"') && contextOf(cl).includes('description:"기록:'), contextOf(cl).slice(0, 160));
}
// codex v2 full fork(#6302) — 0.163+ · v2 모델이면 fork 가 툴 결과까지 물려받는다 → claude 와 같은 교정 넛지, 호출은 codex 판.
{
  const out = write(newSid(), 1500, { harness: "codex", payload: cdx("0.172.0") });
  const c = contextOf(out);
  check("E25 codex 0.172 TUI · v2 모델 1,500자 → 넛지(codex 고정 호출: spawn_agent · fork_turns all · task_name record_<n>)",
    nudged(out) && c.includes(RECORD_FORK_CALL_CODEX) && c.includes('fork_turns:"all"') && c.includes('task_name:"record_') && !c.includes('subagent_type:"fork"') && c.includes("wait_agent"),
    c.slice(0, 240));
}
{
  const a = write(newSid(), 1500, { harness: "codex", payload: cdx("0.163.0") });
  const b = write(newSid(), 1500, { harness: "codex", payload: cdx("0.162.1") });
  check("E26 경계 — 0.163.0 은 넛지, 0.162.1 은 무발화(preserve_fork_prefix 가 생긴 판)", nudged(a) && !nudged(b), `163=${nudged(a)} 162=${nudged(b)}`);
}
{
  const v1 = write(newSid(), 1500, { harness: "codex", payload: cdx("0.172.0", "gpt-5.6-luna") });
  const unk = write(newSid(), 1500, { harness: "codex", payload: cdx("0.172.0", "gpt-unknown-9") });
  const nom = write(newSid(), 1500, { harness: "codex", payload: cdx("0.172.0", "") });
  check("E27 v1 모델(gpt-5.6-luna)·목록에 없는 모델·모델 없음 → 무발화(모르면 fork 를 권하지 않는다)", !nudged(v1) && !nudged(unk) && !nudged(nom), `v1=${nudged(v1)} unk=${nudged(unk)} none=${nudged(nom)}`);
}
{
  const alt = join(SANDBOX, "alt-codex-home");
  writeModels(alt, [{ slug: "gpt-x-alt", multi_agent_version: "v2" }]);
  const a = write(newSid(), 1500, { harness: "codex", payload: cdx("0.172.0", "gpt-x-alt"), extra: { CODEX_HOME: alt } });
  const b = write(newSid(), 1500, { harness: "codex", payload: cdx("0.172.0", "gpt-x-alt") });
  check("E28 CODEX_HOME 이 있으면 그 자리의 모델 목록을 본다", nudged(a) && !nudged(b), `alt=${nudged(a)} default=${nudged(b)}`);
}
{
  const ex = write(newSid(), 1500, { harness: "codex", payload: { ...cdx("0.172.0"), transcript_path: rollout("codex_exec", "exec", "0.172.0") } });
  const ch = write(newSid(), 1500, { harness: "codex", payload: cdx("0.172.0", "gpt-6.1-sol", { agent_id: "019b-child", agent_type: "default" }) });
  const mc = write(newSid(), 1500, { harness: "codex", payload: cdx("0.172.0"), extra: { LIVELY_SESSION_KIND: "delegate" } });
  check("E29 codex 0.172 v2 라도 exec(헤드리스)·자식(agent_id)·기계 세션은 무발화", !nudged(ex) && !nudged(ch) && !nudged(mc), `exec=${nudged(ex)} child=${nudged(ch)} machine=${nudged(mc)}`);
}
// 0.177.4 실측에서 같은 모델의 캐시는 v2였지만 실제 스레드는 v1이었다.
{
  const out = (version, model, extra = {}) => write(newSid(), 1500, {
    harness: "codex", payload: cdx("0.177.4", model, { transcript_path: rollout("codex-tui", "cli", "0.177.4", version) }), extra,
  });
  const installed = join(SANDBOX, "v2-config");
  mkdirSync(installed);
  const config = join(installed, "config.toml");
  writeFileSync(config, "[features.multi_agent_v2]\npreserve_fork_prefix = false\n");
  check("E30 0.177.4는 모델 캐시보다 스레드 실측 버전이 우선", !nudged(out("v1", "gpt-6.1-sol"))
    && nudged(out("v2", "gpt-uncached")) && nudged(out("v3", "gpt-uncached")), "캐시와 스레드 판정 불일치");
  check("E31 상속을 명시적으로 끈 설정은 기록 fork를 안내하지 않음",
    !nudged(out("v2", "gpt-6.1-sol", { CODEX_HOME: installed })), "상속을 끈 세션에 fork 권유");
  writeFileSync(config, "[features.multi_agent_v2]\nenabled = true\n");
  const seeded = write(newSid(), 1500, { harness: "codex", payload: cdx("0.172.0", "gpt-uncached"), extra: { CODEX_HOME: installed } });
  check("E32 0.172 설치 기본값에 v2가 있으면 목록이 없어도 fork 안내", nudged(seeded), "v2 기본값 무시");
  const project = join(SANDBOX, "codex-project");
  mkdirSync(join(project, ".codex"), { recursive: true });
  writeFileSync(join(project, ".codex", "config.toml"), "[features.multi_agent_v2]\npreserve_fork_prefix = false\n");
  const projectDisabled = write(newSid(), 1500, {
    harness: "codex", payload: cdx("0.177.4", "gpt-6.1-sol", {
      cwd: join(project, "nested"), transcript_path: rollout("codex-tui", "cli", "0.177.4", "v2"),
    }),
  });
  check("E33 프로젝트가 부모 이력 보존을 끄면 실행판이 v2여도 메인이 기록", !nudged(projectDisabled), contextOf(projectDisabled));
}
// ③ 기록 방식 알림(SessionStart) — Codex 대화형에만 한 줄.
const start = (payload, { harness = "codex", extra = {} } = {}) => run({ session_id: newSid(), hook_event_name: "SessionStart", source: "startup", ...payload }, { harness, extra });
const hinted = (out) => envelope(out)?.hookEventName === "SessionStart" && contextOf(out).includes("[라이블리 기록 방식]");
{
  const old = start(cdx("0.160.0"));
  const v1 = start(cdx("0.172.0", "gpt-5.6-luna"));
  const res = start({ ...cdx("0.154.0"), source: "resume" });
  const clr = start({ ...cdx("0.154.0"), source: "clear" });
  const frk = start({ ...cdx("0.160.0"), source: "fork" });
  check("S1 codex 대화형인데 fork 가 툴 결과를 못 받는 세션(0.163 미만·v1 모델) → 시작·재개·clear·복제(fork)에 «fork 없이 메인이 바로» 한 줄",
    hinted(old) && hinted(v1) && hinted(res) && hinted(clr) && hinted(frk) && contextOf(old).includes("직접 기록"), `old=${hinted(old)} v1=${hinted(v1)} resume=${hinted(res)} clear=${hinted(clr)} fork=${hinted(frk)}`);
}
{
  const ok172 = start(cdx("0.172.0"));
  const exec = start({ ...cdx("0.154.0"), transcript_path: rollout("codex_exec", "exec", "0.154.0") });
  const claude = start({ transcript_path: null }, { harness: "claude", extra: { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1" } });
  const machine = start(cdx("0.154.0"), { extra: { LIVELY_SESSION_KIND: "distill" } });
  check("S2 지원 Codex 대화형에만 시작 안내(고정 호출), exec·claude·기계 세션은 무발화",
    hinted(ok172) && contextOf(ok172).includes(RECORD_FORK_CALL_CODEX) && !hinted(exec) && !hinted(claude) && !hinted(machine), `172=${hinted(ok172)} exec=${hinted(exec)} claude=${hinted(claude)} machine=${hinted(machine)}`);
}
{
  const out = write(newSid(), 1500, { harness: "codex", payload: { turn_id: "t1", transcript_path: rollout("codex_exec", "exec") } });
  check("E13 codex exec(헤드리스) → 무발화", !nudged(out), contextOf(out).slice(0, 120));
}
{
  const out = write(newSid(), 1500, { harness: "codex", payload: { turn_id: "t1", agent_id: "019a-child", agent_type: "default", transcript_path: rollout("codex-tui", "cli") } });
  check("E14 codex 자식(agent_id) → 무발화", !nudged(out), "넛지함");
}
{
  const sid = newSid();
  const out = write(sid, 1500, { harness: "opencode" });
  check("E15 fork 없는 하네스(opencode) → 무발화(플래그는 선다 — 배선 확인)", !nudged(out) && existsSync(flag(sid, "writeback")), `nudged=${nudged(out)} writeback=${existsSync(flag(sid, "writeback"))}`);
}
check("E16 라이블리 기계 세션(LIVELY_SESSION_KIND≠human) → 무발화", !nudged(write(newSid(), 1500, { extra: { LIVELY_SESSION_KIND: "delegate" } })), "넛지함");
check("E16b 종류 축 이전 세션 — kind 없고 위탁 작업 폴더(LIVELY_TASK_WS)가 있으면 기계 세션(무발화)", !nudged(write(newSid(), 1500, { extra: { LIVELY_TASK_WS: "/w/task-1" } })), "넛지함");
{
  const sid = newSid();
  const mk = (i) => ({ session_id: sid, hook_event_name: "PostToolUse", tool_name: "mcp__lively__task_comment_v6", tool_use_id: `par_${i}`, tool_input: inputOfLen(600), tool_response: {} });
  const outs = await Promise.all([runAsync(mk(1)), runAsync(mk(2))]);
  const count = outs.filter(nudged).length;
  check("E17 병렬 툴콜 두 개(각 600자)가 겹쳐도 합이 유실되지 않고 정확히 한 번 낸다", count === 1 && inlineFiles(sid) === 2, `nudges=${count} files=${inlineFiles(sid)}`);
}
{
  const sid = newSid();
  const p = { session_id: sid, hook_event_name: "PostToolUse", tool_name: "mcp__lively__knowledge_save", tool_use_id: "dup_1", tool_input: inputOfLen(600), tool_response: {} };
  const a = run(p), b = run(p);
  check("E18 같은 호출이 두 번 보고돼도(유저·프로젝트 settings 두 벌) 두 번 세지 않는다(600 → 무발화)", !nudged(a) && !nudged(b) && inlineFiles(sid) === 1, `a=${nudged(a)} b=${nudged(b)} files=${inlineFiles(sid)}`);
}
{
  const sid = newSid();
  const a = write(sid, 700);
  prompt(sid, { agent_id: "a-child", agent_type: "fork" });   // 서브에이전트의 턴 시작(codex 자식도 이 모양으로 낸다)
  const b = write(sid, 700);
  check("E19 서브에이전트의 UserPromptSubmit 은 부모 턴 합계를 지우지 않는다(700+700 → 넛지)", !nudged(a) && nudged(b), `a=${nudged(a)} b=${nudged(b)}`);
}
{
  const sid = newSid();
  const out = write(sid, 1200, { payload: { tool_use_id: undefined } });
  check("E20 tool_use_id 가 없어도 센다(1,200 → 넛지)", nudged(out) && inlineFiles(sid) === 1, `nudged=${nudged(out)} files=${inlineFiles(sid)}`);
}
{
  const a = write(newSid(), 1500, { harness: "codex", payload: { turn_id: "t1", transcript_path: null } });
  const b = write(newSid(), 1500, { harness: "codex", payload: { turn_id: "t1", transcript_path: join(SANDBOX, "no-such-rollout.jsonl") } });
  check("E21 codex 대화 파일이 없거나(null — exec --ephemeral) 못 읽으면 헤드리스로 본다(무발화 — 틀린 fork 권유는 기록 유실)", !nudged(a) && !nudged(b), `null=${nudged(a)} missing=${nudged(b)}`);
}
{
  const bare = join(SANDBOX, "tmp-fresh");   // 플래그 디렉터리가 아직 없는 임시폴더
  mkdirSync(bare, { recursive: true });
  const out = write(newSid(), 1200, { tmp: bare });
  check("E22 플래그 디렉터리가 없어도 만들고 센다(넛지)", nudged(out) && existsSync(join(bare, "lively-hooks")), `nudged=${nudged(out)}`);
}
{
  const sid = newSid();
  write(sid, 1500);
  check("E23 플래그 기록(.lively·.writeback)은 종전대로 선다", existsSync(flag(sid, "lively")) && existsSync(flag(sid, "writeback")), "플래그 없음");
}
{
  const sid = newSid();
  write(sid, 1200);
  const out = prompt(sid);
  check("E24 턴 시작(UserPromptSubmit)은 아무것도 출력하지 않는다", out.trim() === "", `out=${out.slice(0, 120)}`);
}

// ── C. 압축 넛지 ──────────────────────────────────────────────────────────
// 미기록 작업 세션 = .lively + .worked 가 .writeback 보다 나중(초 단위로 벌린다).
function session({ lively = true, worked = true, writebackAgo = null, workedAgo = 0 } = {}) {
  const sid = newSid();
  const at = (f, secAgo) => { writeFileSync(flag(sid, f), ""); const t = (Date.now() - secAgo * 1000) / 1000; utimesSync(flag(sid, f), t, t); };
  if (lively) at("lively", 600);
  if (worked) at("worked", workedAgo);
  if (writebackAgo !== null) at("writeback", writebackAgo);
  return sid;
}
const precompactPayload = (sid, payload = {}) => ({ session_id: sid, hook_event_name: "PreCompact", trigger: "auto", custom_instructions: null, ...payload });
const precompact = (sid, { harness = "claude", payload = {}, now } = {}) => run(precompactPayload(sid, payload), { harness, now });
const compactStart = (sid, { harness = "claude", source = "compact", payload = {}, now } = {}) =>
  run({ session_id: sid, hook_event_name: "SessionStart", source, ...payload }, { harness, now });
// claude PreCompact 의 stdout 은 **평문**이어야 한다(JSON 이면 압축 요약 지시문이 아니라 봉투로 읽힌다) — 비어 있지 않은 평문인가.
const plainText = (out) => out.trim().length > 0 && envelope(out) === null && !out.trim().startsWith("{");
{
  const out = precompact(session({ writebackAgo: 120, workedAgo: 10 }));
  check("C1 claude PreCompact · 기록 뒤 작업 있음 → 평문 요약 지시문", plainText(out) && out.includes("미기록"), out.slice(0, 120));
}
{
  const a = precompact(session({ writebackAgo: 5, workedAgo: 60 }));
  const b = precompact(session({ worked: false }));
  const c = precompact(session({ lively: false }));
  check("C2 기록이 작업보다 나중·작업 없음·라이블리 세션 아님 → 무출력", !a.trim() && !b.trim() && !c.trim(), `a=${a.slice(0, 60)} b=${b.slice(0, 60)} c=${c.slice(0, 60)}`);
}
{
  const same = session({ writebackAgo: 30, workedAgo: 30 });
  check("C2b 경계 — 기록과 작업이 같은 시각이면 기록한 것으로 본다(무출력)", !precompact(same).trim(), "출력함");
}
{
  const fresh = session();
  writeFileSync(flag(fresh, "writeback-pending.a7"), "");
  const stale = session();
  writeFileSync(flag(stale, "writeback-pending.a8"), "");
  const t = (Date.now() - 21 * 60_000) / 1000; utimesSync(flag(stale, "writeback-pending.a8"), t, t);
  const a = precompact(fresh), b = precompact(stale);
  check("C3 기록 fork 진행 중(20분 안 표시)이면 무출력, 21분 지난 표시는 무시", !a.trim() && plainText(b), `fresh=${a.slice(0, 60)} stale=${b.slice(0, 60)}`);
}
{
  const a = precompact(session(), { payload: { agent_id: "a9" } });
  const b = precompact(session(), { harness: "codex" });
  check("C4 서브에이전트의 압축·codex PreCompact → 무출력(codex PreCompact 는 턴 중단만 된다)", !a.trim() && !b.trim(), `sub=${a.slice(0, 60)} codex=${b.slice(0, 60)}`);
}
{
  const out = compactStart(session());
  const h = envelope(out);
  check("C5 claude 압축 직후 SessionStart(compact) → SessionStart 봉투 additionalContext(고정 fork 지시문)", h?.hookEventName === "SessionStart" && h.additionalContext.includes(RECORD_FORK_PROMPT), out.slice(0, 200));
}
{
  const out = compactStart(session(), { payload: { agent_id: "a10", agent_type: "fork" } });
  check("C5b 서브에이전트의 압축 직후 SessionStart → 무출력", !out.trim(), out.slice(0, 120));
}
{
  const sid = session();
  const a = precompact(sid), b = precompact(sid);
  const c = compactStart(sid), d = compactStart(sid);
  check("C5c 같은 압축에 훅이 두 벌(유저·프로젝트 settings)이어도 지시문·알림은 한 번씩", plainText(a) && !b.trim() && envelope(c) !== null && !d.trim(), `pre=[${!!a.trim()},${!!b.trim()}] resume=[${!!c.trim()},${!!d.trim()}]`);
}
{
  // 시계 못박기가 죽어 있으면 아래 행들은 벽시계로 돌아 아무 경계도 안 걸친 채 통과한다 — 먹는지부터 본다.
  const seen = execFileSync(process.execPath, ["--import", CLOCK, "-e", "process.stdout.write(String(Date.now()))"], { env: { ...process.env, RN_NOW_MS: "1234567890123" }, encoding: "utf8" });
  check("C5d0 배선 — 못박은 시계가 자식 node 에 실제로 먹는다", seen === "1234567890123", `seen=${seen}`);
}
{
  // CI 실측(2026-10-14 10:33:00Z · #4729): C5c 가 pre=[true,true] 로 한 번 빨갰다. 두 벌이 분 경계(…:59.9 → …:00.0)를
  //  사이에 두고 돌면 1분 칸 표식이 서로 다른 칸을 잡아 둘 다 냈다. 경계 50ms 앞·뒤로 시계를 못박아 그 조건을 매번 재현한다.
  const edge = (Math.floor(Date.now() / 60_000) + 1) * 60_000;
  const sid = session();
  const a = precompact(sid, { now: edge - 50 }), b = precompact(sid, { now: edge + 50 });
  const c = compactStart(sid, { now: edge + 60_000 - 50 }), d = compactStart(sid, { now: edge + 60_000 + 50 });
  check("C5d 두 벌이 분 경계를 사이에 두고 돌아도(…:59.95 → …:00.05) 지시문·알림은 한 번씩", plainText(a) && !b.trim() && envelope(c) !== null && !d.trim(), `pre=[${!!a.trim()},${!!b.trim()}] resume=[${!!c.trim()},${!!d.trim()}]`);
}
{
  const t = Date.now();
  const sid = session();
  const r = [precompact(sid, { now: t }), compactStart(sid, { now: t + 30_000 }), precompact(sid, { now: t + 120_000 }), compactStart(sid, { now: t + 150_000 })];
  check("C5e 같은 세션의 다음 압축(2분 뒤)은 지시문·알림을 다시 낸다", plainText(r[0]) && envelope(r[1]) !== null && plainText(r[2]) && envelope(r[3]) !== null, `pre=[${!!r[0].trim()},${!!r[2].trim()}] resume=[${!!r[1].trim()},${!!r[3].trim()}]`);
}
{
  // 창의 경계 — 앞 벌이 낸 뒤 창 안(창-1ms)이면 같은 압축의 두 번째 벌, 창만큼 지났으면 다음 압축이다. 시계 칸과 무관하게 정각에서 잰다.
  const t = Math.floor(Date.now() / 60_000) * 60_000;
  const sid = session();
  const r = [precompact(sid, { now: t }), precompact(sid, { now: t + COMPACT_ONCE_MS - 1 }), precompact(sid, { now: t + COMPACT_ONCE_MS })];
  check(`C5f 경계 — 앞 벌 뒤 ${COMPACT_ONCE_MS - 1}ms 는 무출력, ${COMPACT_ONCE_MS}ms 는 다음 압축으로 보고 낸다`, plainText(r[0]) && !r[1].trim() && plainText(r[2]), `pre=[${r.map((o) => !!o.trim())}]`);
}
{
  // 실제 배선의 모양 — 두 벌은 하네스가 **나란히** 띄운다. 동시에 떠도 정확히 하나만 낸다(세 번 — 경합을 여러 번 굴린다).
  const counts = [];
  for (let i = 0; i < 3; i++) {
    const sid = session();
    const outs = await Promise.all([runAsync(precompactPayload(sid)), runAsync(precompactPayload(sid))]);
    counts.push(outs.filter((o) => plainText(o)).length);
  }
  check("C5g 두 벌이 동시에 떠도 지시문은 정확히 한 번", counts.every((c) => c === 1), JSON.stringify(counts));
}
{
  // 그 경합의 좁은 틈 — 다른 벌이 칸을 막 만들고 시각을 아직 못 쓴 순간(빈 칸)도 «방금 낸 것» 이다.
  const sid = session();
  writeFileSync(flag(sid, "compact-once.pre.1"), "");
  const out = precompact(sid);
  check("C5h 다른 벌이 칸만 만들고 시각을 아직 못 쓴 순간이면 무출력", !out.trim(), out.slice(0, 120));
}
{
  const t = Date.now();
  const a = precompact(session(), { now: t }), b = precompact(session(), { now: t });
  check("C5i 다른 세션이 같은 순간 압축하면 둘 다 낸다(한 번 판정은 세션마다)", plainText(a) && plainText(b), `a=${!!a.trim()} b=${!!b.trim()}`);
}
{
  const a = compactStart(session(), { source: "startup" });
  const b = compactStart(session({ writebackAgo: 1, workedAgo: 30 }));
  check("C6 startup 이거나 미기록 작업이 없으면 무출력(종전 SessionStart 동작 그대로)", !a.trim() && !b.trim(), `startup=${a.slice(0, 60)} recorded=${b.slice(0, 60)}`);
}
{
  const tui = compactStart(session(), { harness: "codex", payload: { transcript_path: rollout("codex-tui", "cli") } });
  const exec = compactStart(session(), { harness: "codex", payload: { transcript_path: rollout("codex_exec", "exec") } });
  check("C7 codex 0.154 압축 직후 — TUI·exec 둘 다 안내는 하되 fork 없이 바로 쓰라고 한다(시작 알림과 겹쳐 두 번 내지 않는다)",
    envelope(tui)?.hookEventName === "SessionStart" && contextOf(tui).includes("fork 없이") && !contextOf(tui).includes(RECORD_FORK_PROMPT) && contextOf(exec).includes("fork 없이")
      && !contextOf(tui).includes("[라이블리 기록 방식]") && tui.trim().split("\n").length === 1,
    `tui=${contextOf(tui).slice(0, 80)} exec=${contextOf(exec).slice(0, 80)}`);
  const v2 = compactStart(session(), { harness: "codex", payload: { transcript_path: rollout("codex-tui", "cli", "0.172.0"), model: "gpt-6.1-sol" } });
  check("C7b codex 0.172 v2 압축 직후 — codex 고정 fork 호출을 가리킨다", contextOf(v2).includes(RECORD_FORK_CALL_CODEX), contextOf(v2).slice(0, 200));
}

// ── G. 세션 주입 가이드 ↔ 넛지 — 같은 고정 지시문 (#4220) ─────────────────────────────
//  가이드(모든 세션에 주입)와 넛지 문구가 서로 다른 호출을 가리키면 모델이 두 벌을 오간다. 문장 하나를 두 곳이 글자 그대로 공유한다.
{
  const guide = readFileSync(join(HERE, "..", "..", "src", "org", "delivery", "knowledge-index.ts"), "utf8");
  check("G1 세션 주입 가이드에 넛지와 같은 고정 fork 지시문이 글자 그대로 있다", guide.includes(RECORD_FORK_PROMPT), "가이드와 RECORD_FORK_PROMPT 가 어긋남");
  check("G2 옛 «생기면 즉시 knowledge_save» 규칙이 가이드에서 빠졌다", !guide.includes("생기면 즉시 `knowledge_save`") && !guide.includes("그 자리에서(in-flow)"), "옛 문장이 남아 있음");
  check("G3 고정 지시문은 짧다(메인 멈춤 몇 초 — 200자 이하)", RECORD_FORK_PROMPT.length <= 200, `길이 ${RECORD_FORK_PROMPT.length}`);
  // TS 문자열 안의 \" 를 풀어 호출 모양 그대로 대조한다(가이드가 가리키는 호출 = 넛지가 가리키는 호출).
  const plain = guide.replace(/\\"/g, '"');
  //  codex 호출은 가이드에 없다(#6320) — 쓸 수 있는 판인지 재는 세션 시작 안내(recordModeHint)가 알려 주고, 가이드는 그 안내의 이름을 가리킨다.
  const hint = recordModeHint({ harnessId: "codex", payload: { source: "startup", transcript_path: rollout("codex-tui", "cli", "0.172.0"), model: "gpt-6.1-sol" }, env: {} }) || "";
  check("G4 가이드에 claude 고정 호출이 넛지와 글자 그대로 있고, codex 호출은 세션 시작 안내가 싣는다(#6302 · #6320)",
    plain.includes(RECORD_FORK_CALL) && !plain.includes("spawn_agent{") && plain.includes("«라이블리 기록 방식» 안내") && hint.startsWith("[라이블리 기록 방식]") && hint.includes(RECORD_FORK_CALL_CODEX),
    `claude=${plain.includes(RECORD_FORK_CALL)} hint=${hint.slice(0, 120)}`);
}

// ── W. 배선 — 이 훅이 실제로 그 이벤트에 불리는가(user-install 의 claude user-level 블록) ──────────────
{
  const { userLevelHooksBlock } = await import("../setup/user-install.mjs");
  const blk = userLevelHooksBlock();
  const wfEntries = (ev) => (blk[ev] || []).filter((e) => (e.hooks || []).some((h) => String(h.command).includes("work-flag.mjs")));
  const matchers = wfEntries("SessionStart").map((e) => e.matcher);
  check("W1 claude SessionStart — 종전 startup|resume|clear 엔트리는 그대로, compact 는 새 엔트리", matchers.includes("startup|resume|clear") && matchers.includes("compact"), JSON.stringify(matchers));
  check("W2 claude PreCompact 에 work-flag 배선", wfEntries("PreCompact").length === 1, JSON.stringify(blk.PreCompact));
  check("W3 교정 넛지는 기존 PostToolUse mcp__lively__.* 엔트리가 낸다(새 matcher 없음)", wfEntries("PostToolUse").some((e) => e.matcher === "mcp__lively__.*"), JSON.stringify(wfEntries("PostToolUse").map((e) => e.matcher)));
}

rmSync(SANDBOX, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
