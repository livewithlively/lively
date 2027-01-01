// 컴퓨터를 쓰는 실행에 더 까는 것(#6666) — 그 신원에 배정된 서브에이전트 · 커맨드 · 훅을 파일과 하네스 설정으로 옮긴다. 순수하다(무엇이 배정됐는지는 run-assets 가 정한다).
//  사람의 컴퓨터에서는 러너 하나(kit/hooks/run-custom.mjs)가 게이트웨이에서 훅을 받아 돌린다. 실행에는 훅을 파일로 깔고, 하네스가 얇은 실행기(run-hook-call)를 거쳐 부른다. 본문 · 붙는 자리 · 받는 입력이 같다.
//  머리글에서 넘기는 것은 이름 · 설명 · (서브에이전트의) 도구뿐이다. 모델 · 권한 방식 · 훅 · 서버 연결은 넘기지 않는다 — 무엇으로 돌고 무엇을 쓸 수 있는지는 정책이 정한다.
import type { RunKit } from "../../agent-runtime/contract.js";
import type { RunAsset } from "./run-assets.js";
import { HOOK_CALL_FILE, HOOK_CALL_SOURCE, hookCommand } from "./run-hook-call.js";

/** 파일 이름으로 쓸 수 있는 id 만 — 저장소의 id 규칙과 같다. 어긋나면 싣지 않는다(폴더를 벗어나는 이름을 만들지 못하게). */
const FILE_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const head = (fields: Record<string, string>): string => `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n\n`;
const oneLine = (s: string, max: number): string => { const t = s.replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
/**
 * 서브에이전트에게 준 도구 — 본 실행이 가진 것보다 넓어지지 않는다(하네스가 겹치는 것만 준다). 빈 글 = 적히지 않았거나 모두(*) — 본 실행과 같다.
 *  null = 적혀 있는데 읽을 이름이 하나도 없다(빈 목록 · 괄호가 든 이름뿐). 그대로 두면 «적히지 않음» 이 되어 도구가 오히려 넓어지므로, 부르는 쪽이 싣지 않는다.
 */
export function subagentTools(v: unknown): string | null {
  if (v === undefined) return "";
  const xs = (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(",") : []).map((x) => x.trim());
  return xs.includes("*") ? "" : xs.filter((x) => /^[A-Za-z][A-Za-z0-9_*-]{0,127}$/.test(x)).join(", ") || null;
}
/** 훅의 시간(초) — 사람의 러너와 같은 자다. 짧게 자르면 막으려던 훅이 답하기 전에 끊긴다. 끊는 것은 얇은 실행기이고, 하네스의 상한은 그보다 조금 뒤다. */
const hookSeconds = (v: number): number => Math.min(Math.max(Math.round(v) || 10, 1), 120);
/** 도구 이름을 가르는 글 — 사람의 러너는 «이름 어디에든 들어 있으면» 이고 하네스는 «이름 전체» 다. 같은 도구에 붙게 앞뒤를 연다. 깨진 글이면 null(넓히지 않고 싣지 않는다). */
function matcherOf(m: string | null): string | null {
  if (!m || m === "*" || m === ".*") return "";
  try { new RegExp(m); } catch { return null; }
  return `.*(?:${m}).*`;
}

export function kitOf(assets: readonly RunAsset[]): RunKit {
  const files: RunKit["files"] = [], hooks: Record<string, unknown[]> = {};
  const required = new Set<string>();
  for (const a of assets) {
    if (a.kind === "hook" && a.must) required.add(a.id);
    if (!a.notCarried && a.pairedHook) required.add(a.pairedHook);
    if (a.notCarried || !a.source || !FILE_ID.test(a.id)) continue;
    if ("asset" in a.source) {
      const x = a.source.asset, description = oneLine(x.description || x.label || x.id, 1000), hint = x.frontmatter?.["argument-hint"], tools = subagentTools(x.frontmatter?.tools);
      if (a.kind === "subagent" && tools !== null) files.push({ path: `agents/${a.id}.md`, text: `${head({ name: a.id, description, ...(tools ? { tools } : {}) })}${x.body.trim()}\n` });
      if (a.kind === "command") files.push({ path: `commands/${a.id}.md`, text: `${head({ description, ...(typeof hint === "string" && hint.trim() ? { "argument-hint": oneLine(hint, 200) } : {}) })}${x.body.trim()}\n` });
    } else {
      const h = a.source.hook, matcher = matcherOf(h.matcher);
      if (matcher === null || !h.source_code.trim()) continue;
      files.push({ path: `hooks/${a.id}.mjs`, text: h.source_code });
      (hooks[h.event] ??= []).push({ ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command: hookCommand(a.id, hookSeconds(h.timeout_sec)), timeout: hookSeconds(h.timeout_sec) + 5 }] });
    }
  }
  const installed = new Set(files.map(f=>f.path));
  for (const id of required) {
    if (!installed.has(`hooks/${id}.mjs`)) throw new Error("필수 훅을 적용할 수 없어 업무를 시작하지 않았습니다. 훅의 설정과 실행할 AI 도구를 확인해 주세요.");
  }
  if (!Object.keys(hooks).length) return { files, hooks: null };
  files.push({ path: `hooks/${HOOK_CALL_FILE}`, text: HOOK_CALL_SOURCE });
  return { files, hooks };
}
