// 창 안에서 바뀐 대화 id 와 원래 대화 판정(claude-lineage.mjs) — 값으로 잰다.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentClaudeSession, launchedBy, noteClaudeSession, processBorn } from "./claude-lineage.mjs";

const id = (n) => `0000000${n}-0000-4000-8000-000000000000`;
const [A, B, C] = [1, 2, 3].map(id);
const dir = mkdtempSync(join(tmpdir(), "claude-lineage-"));
const noFile = () => { throw Object.assign(new Error("없음"), { code: "ENOENT" }); };
const at = (sid, o = {}) => noteClaudeSession({
  payload: { session_id: sid, transcript_path: "/t.jsonl", agent_id: o.agent, hook_event_name: o.source ? "SessionStart" : "UserPromptSubmit", source: o.source },
  env: { CLAUDE_PID: String(o.pid ?? 100), CLAUDE_CODE_SESSION_ID: o.env ?? sid, ...(o.box ? { LIVELY_SESSION_ID: "box-a-00000000" } : {}) },
  dir, isOwn: () => !o.foreign, born: () => o.born ?? "t0", info: () => (o.args ? { args: o.args } : null), readHead: o.head === undefined ? noFile : () => o.head,
});
let pass = 0;
const ok = (got, want, name) => { assert.equal(got, want, name); pass++; };
try {
  ok(at(A, { source: "startup" }), "", "새 대화는 원래 대화가 없다");
  ok(at(A), "", "같은 대화의 다음 턴");
  ok(currentClaudeSession(100, "t0", { dir }), A, "프록시가 지금 대화를 읽는다");
  ok(at(B, { agent: "a1" }), "", "하위 에이전트의 훅은 창의 대화를 바꾸지 않는다");
  ok(at(B, { foreign: true }), "", "CLAUDE_PID 를 물려받기만 한 프로세스도 바꾸지 않는다");
  ok(currentClaudeSession(100, "t0", { dir }), A, "그래서 프록시는 그대로다");
  ok(at(B), A, "/branch — 같은 창의 직전 대화");
  ok(at(B), A, "다음 이벤트에도 원래 대화를 기억한다");
  ok(currentClaudeSession(100, "t0", { dir }), B, "프록시도 새 대화로 넘어간다");
  ok(at(C, { source: "clear" }), "", "/clear 는 새로 시작이다");
  ok(at(C), "", "/clear 뒤 첫 지시도 새로 시작이다");
  ok(currentClaudeSession(100, "t1", { dir }), "", "번호가 재사용된 다른 프로세스의 기록은 믿지 않는다");
  ok(at(A, { born: "t1", source: "startup" }), "", "번호가 재사용된 창은 앞 창의 대화를 물려받지 않는다");

  ok(at(B, { pid: 101, env: A }), A, "시작 훅 없이 갈라졌어도 env 의 대화 id 로 안다");
  ok(at(B, { pid: 102, args: ["claude", "--resume", A, "--fork-session"] }), A, "새 창으로 갈라 연 대화는 인자로 안다");
  ok(at(B, { pid: 103, args: ["claude", "--resume", A], head: `{"forkedFrom":{"sessionId":"${C}","messageUuid":"x"}}` }), C, "대화 파일의 표식이 먼저다");
  ok(at(A, { pid: 104, source: "startup" }), "", "준비");
  ok(at(B, { pid: 104, source: "resume", head: "{}" }), "", "있던 대화를 다시 연 것은 갈라진 것이 아니다");
  ok(at(B, { pid: 105, env: A, box: true }), "", "라이블리가 띄운 창은 보지 않는다");
  ok(at(B, { pid: 106, env: A, born: "" }), "", "프로세스를 못 읽으면 판단하지 않는다");
  ok(at(A, { pid: 107, source: "startup" }), "", "준비");
  ok(at(B, { pid: 107, source: "clear", born: "" }), "", "프로세스를 못 읽는 순간의 /clear");
  ok(at(B, { pid: 107 }), "", "그래도 다음 첫 지시가 직전 대화를 잇지 않는다");
  ok(currentClaudeSession(107, "t0", { dir }), "", "그 기록은 프록시가 믿지 않는다");
  const chain = (m) => (p) => (m[p] ? { ppid: m[p], args: ["x"] } : null);
  ok(launchedBy(50, chain({}), 50), true, "Claude 가 훅을 직접 띄웠다");
  ok(launchedBy(50, chain({ 60: 50 }), 60), true, "셸 한 겹을 거쳤다");
  ok(launchedBy(50, chain({ 60: 61, 61: 62, 62: 50 }), 60), false, "멀리 있는 바깥 Claude 는 제 창이 아니다");
  ok(launchedBy(process.ppid), true, "실제 프로세스에서도 부모를 알아본다");
  if (process.platform !== "win32") ok(processBorn(process.pid) !== "" && processBorn(process.pid) === processBorn(process.pid), true, "뜬 시각을 실제로 읽는다");
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(`claude-lineage tests: ${pass} passed`);
