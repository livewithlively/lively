// 실행에 실린 훅을 부르는 얇은 실행기(#6666) — 하네스가 이것을 부르고, 이것이 훅을 부른다. 같은 훅이 사람의 컴퓨터(kit/hooks/run-custom.mjs)와 에이전트의 실행에서 같은 입력을 받고 같은 뜻으로 막게 한다.
//  맞추는 것 넷:
//   · 이름 — 실행에는 스킬 · 서브에이전트 · 커맨드를 플러그인으로 주어 이름 앞에 «lively:» 가 붙는다(skill · subagent_type · agent_type). 훅은 배정된 이름으로 견주므로 떼어 넘긴다.
//   · 오류로 끝난 훅 — 사람 쪽은 그때까지 찍은 답을 살린다. 하네스는 0 이 아니면 답을 버리므로, 막으라고 찍고 나서 죽은 훅이 막지 못한다. 그래서 0 으로 끝낸다(2 는 하네스의 «막기» 약속이라 그대로 넘긴다).
//   · 시간 — 훅마다 정한 초에 끊고, 언제 끊기는지 LIVELY_HOOK_TIMEOUT_MS 로 알려 준다.
//   · 훅이 남긴 자식이 출력을 쥐고 있어도 기다리지 않는다. 출력이 끝없는 훅은 상한에서 끊는다.
//  조직이 «막기를 전하지 않음» 으로 둔 설정(hook_relay_decisions)은 보지 않는다 — 에이전트의 실행에서는 훅의 막기를 늘 지킨다.

/** 훅 파일 옆에 두는 파일 이름 — 훅의 id 는 글자 · 숫자로 시작하므로 겹치지 않는다. */
export const HOOK_CALL_FILE = "_call.mjs";
/** 하네스에 적을 명령 — 작업 판이 도는 node 로 부른다(PATH 에 node 가 없는 컴퓨터에서도 훅이 돌게). */
export const hookCommand = (id: string, seconds: number): string => `"\${LVLY_NODE:-node}" "$CLAUDE_CONFIG_DIR/hooks/${HOOK_CALL_FILE}" "${id}" ${seconds}`;

export const HOOK_CALL_SOURCE = `// 라이블리가 만든 파일 — 훅 하나를 부른다: _call.mjs <훅 id> <초>
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const [id, seconds] = process.argv.slice(2), limit = Math.max(1, Number(seconds) || 10) * 1000, PREFIX = "lively:", OUTPUT_MAX = 4 * 1024 * 1024;
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
let input = Buffer.concat(chunks).toString("utf8");
const bare = (o, keys) => { if (o && typeof o === "object") for (const k of keys) if (typeof o[k] === "string" && o[k].startsWith(PREFIX)) o[k] = o[k].slice(PREFIX.length); };
try { const j = JSON.parse(input); bare(j, ["agent_type"]); bare(j.tool_input, ["skill", "subagent_type"]); input = JSON.stringify(j); } catch { /* 읽지 못한 입력은 그대로 넘긴다 */ }
const out = [], err = [];
let ended = false;
const end = (code) => {
  if (ended) return; ended = true;
  process.stderr.write(Buffer.concat(err), () => process.stdout.write(Buffer.concat(out), () => process.exit(code === 2 ? 2 : 0)));
};
const child = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), id + ".mjs")],
  { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, LIVELY_HARNESS: "claude", LIVELY_HOOK_TIMEOUT_MS: String(limit) } });
const timer = setTimeout(() => child.kill("SIGKILL"), limit);
let size = 0;
const take = (to) => (d) => { if (size > OUTPUT_MAX) return; to.push(d); if ((size += d.length) > OUTPUT_MAX) child.kill("SIGKILL"); };
child.stdout.on("data", take(out)); child.stderr.on("data", take(err));
child.on("error", (e) => { clearTimeout(timer); err.push(Buffer.from("[lively] 훅 " + id + " 을 띄우지 못했다: " + e.message + "\\n")); end(0); });
child.on("exit", (code) => { clearTimeout(timer); setTimeout(() => end(code), 200); });
child.on("close", (code) => end(code));
child.stdin.on("error", () => { /* 입력을 읽지 않고 끝난 훅 */ });
child.stdin.end(input);
`;
