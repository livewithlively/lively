// #6704 — 다른 컴퓨터에서 이을 수 있는 실행에 까는 훅. 저장 지점을 담는 동안 다음 도구의 시작을 붙들고, 바깥에 쓰는 도구의 앞뒤를 게이트웨이에 적는다. 무엇이 «바깥에 쓰는 것» 인지와 막는 말은 사람 세션과 같은
//  글(kit/hooks/effect-gate.mjs)이 정한다. 다른 것은 묻는 길뿐이다 — 판(runner)이 연 문(env LVLY_GATE)으로 묻는다. 작업의 비밀은 판만 가진다.
import { readFile } from "node:fs/promises";

const CALL = `// 라이블리가 만든 파일 — 바깥에 쓰는 도구의 앞(before) · 뒤(after)에 부른다.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before } from "./effect-gate.mjs";
setTimeout(() => process.exit(0), 60_000).unref();   // 하네스가 갑자기 사라지면 입력이 닫히지 않을 수 있다(윈도우). 하네스는 40초에 이미 그만 기다린다
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const post = async (body, ms) => { try { const r = await fetch(process.env.LVLY_GATE, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(ms) }); return r.ok ? await r.json() : null; } catch { return null; } };
const input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"), o = { env: { LIVELY_SESSION_ID: "box-run", LIVELY_EFFECTS: "1" }, lively: path.dirname(path.dirname(fileURLToPath(import.meta.url))), post };
if (process.argv[2] === "after") await after(input, o);
else {
  await post({ phase: "hold" }, 15_000);
  const r = await before(input, o);
  if (r?.deny) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: r.deny } }));
}
`;
let gate: Promise<string> | null = null;
type Kit = { files: Array<{ path: string; text: string }>; hooks: Record<string, unknown> | null };
/** 배정된 것에 이 훅을 더한다. 배정된 훅은 그대로 함께 돈다. */
export async function withEffectGate(kit: Kit): Promise<Kit> {
  const text = await (gate ??= readFile(new URL("../../kit/hooks/effect-gate.mjs", import.meta.url), "utf8").catch((e) => { gate = null; throw e; }));
  const hook = (when: string, seconds: number): unknown => ({ hooks: [{ type: "command", command: `"\${LVLY_NODE:-node}" "$CLAUDE_CONFIG_DIR/hooks/_effect.mjs" ${when}`, timeout: seconds }] });
  const more = (event: string, h: unknown): unknown[] => [...(Array.isArray(kit.hooks?.[event]) ? kit.hooks![event] as unknown[] : []), h];
  return { files: [...kit.files, { path: "hooks/effect-gate.mjs", text }, { path: "hooks/_effect.mjs", text: CALL }],
    hooks: { ...kit.hooks, PreToolUse: more("PreToolUse", hook("before", 40)), PostToolUse: more("PostToolUse", hook("after", 5)),
      PostToolUseFailure: more("PostToolUseFailure", hook("after", 5)) } };   // 실패한 도구에는 PostToolUse 대신 이것이 불린다(실측 2.1.356). 끝을 알리지 않으면 그 뒤로 한 동작이 모두 «결과를 모름» 이 된다
}
