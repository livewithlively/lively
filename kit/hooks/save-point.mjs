// #6706 — 답을 하던 도중에도 중앙에 저장한다. 긴 턴이 도는 사이 컴퓨터가 끊기면 중앙은 마지막으로 저장한 데서 잇는데, 턴이 끝날 때만 저장하면 그 턴을 처음부터 다시 한다.
//  run-custom 이 도구 호출 앞뒤에 부른다. 저장은 중앙이 이 컴퓨터의 노드에 시켜서 하고, 여기서는 때와 순서만 맞춘다.
//   · 때는 여기서 안다. 턴의 첫 도구부터, 또는 마지막 저장에서 1분이 지나기 전에는 아무 데도 묻지 않는다.
//   · 저장을 맡기면 기다리지 않고 끝난다. 하네스는 이 훅이 끝난 다음에 도구의 결과를 원문에 적으므로, 기다리면 저장할 것이 생기지 않는다(2.1.358 실측).
//   · 그 대신 맡긴 때부터 HOLD_MS 동안은 다음 도구를 시작하지 않는다. 중앙이 끝났다고 답하면 곧바로 시작한다. 저장하는 폴더에 다음 도구가 한 일이 섞이지 않는다.
//     중앙은 이 약속만 믿고 그보다 일찍 마친다(src/agent-runtime/execution-watch.ts 의 COMMIT_MS). 답을 듣지 못했으면 시작했는지 모르므로 약속한 때까지 기다린다.
//  읽기전용이거나 라이블리를 끈 세션은 맡기지 않는다. 이어받을 수 없는 세션(중앙, 프로젝트 밖)은 중앙이 한참 뒤에 다시 물으라고 답한다.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const EVERY_MS = 60_000, HOLD_MS = 12_000;
const AGAIN_MS = 10_000, ASK_MS = 2_000, OLD_MS = 7 * 24 * 60 * 60_000;

const sessionOf = (env) => { const id = String(env.LIVELY_SESSION_ID || ""); return /^box-[A-Za-z0-9-]+$/.test(id) ? id : ""; };
const fileOf = (lively, id) => join(lively, "exec", `${id}.point`);
// {turn, next, until} — 지금 턴, 다음에 맡길 때, 다음 도구를 붙들어 두기로 한 때. 함께 부른 도구의 훅이 동시에 적으면 나중 것이 남는다. 읽지 못하면 처음부터 센다.
const read = (f) => { try { const p = JSON.parse(readFileSync(f, "utf8")); return p && typeof p === "object" ? p : {}; } catch { return {}; } };
function write(lively, id, p) {
  const dir = join(lively, "exec"), f = fileOf(lively, id);
  try {
    if (!existsSync(f)) {   // 이 세션의 첫 기록이다. 오래전에 끝난 세션의 것을 함께 치운다
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const n of readdirSync(dir)) if (n.endsWith(".point")) { try { if (Date.now() - statSync(join(dir, n)).mtimeMs > OLD_MS) rmSync(join(dir, n), { force: true }); } catch { /* 다른 세션이 먼저 지웠다 */ } }
    }
    writeFileSync(f, JSON.stringify(p), { mode: 0o600 });
  } catch { /* 적지 못하면 도중에 저장하지 않을 뿐이다 */ }
}

/** 도구를 부르기 직전. 저장하는 중이면 끝날 때까지 기다린다. 턴의 첫 도구면 그때부터 1분을 센다. nested 는 이 세션의 셸이 띄운 다른 하네스의 도구다. */
export async function hold(input, { env, lively, post, nested = false, now = Date.now, pause = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const id = sessionOf(env);
  if (!id) return;
  let p = read(fileOf(lively, id));
  const left = Number(p.until) - now(), turn = String(input.prompt_id || input.turn_id || "");
  if (left > 0 && left <= HOLD_MS) {
    const until = p.until;
    if (!await post({ phase: "hold" }, left)) await pause(Math.max(0, until - now()));
    p = read(fileOf(lively, id));
    if (p.until === until) write(lively, id, p = { ...p, until: 0 });
  }
  if (!nested && !input.agent_id && p.turn !== turn) write(lively, id, { ...p, turn, next: now() + EVERY_MS });
}
/**
 * 도구가 끝난 직후. 때가 되었으면 저장을 맡긴다. 아직 올라온 기록이 없는 첫 턴이면 중앙이 기록을 올릴 훅의 이름을 답한다. 그 훅을 돌린 다음 again 으로 다시 맡긴다.
 * @param post (body, timeoutMs) => 중앙의 답(JSON) · 닿지 못하면 null
 * @returns {Promise<string>} 먼저 돌릴 훅의 이름. 없으면 빈 글
 */
export async function point(input, { env, lively, post, quiet = false, nested = false, again = false, now = Date.now }) {
  const id = sessionOf(env), call = String(input.tool_use_id || input.toolUseId || input.call_id || "").slice(0, 200);
  if (!id || quiet || nested || !call || input.agent_id) return "";   // 하위 에이전트가 도는 동안에는 본 대화의 도구가 끝나지 않은 것이다
  const p = read(fileOf(lively, id)), t = now();
  if (!(Number(p.next) > 0)) { write(lively, id, { ...p, next: t + EVERY_MS }); return ""; }
  if (t < p.next && !again) return "";
  write(lively, id, { ...p, next: t + EVERY_MS, until: t + HOLD_MS });   // 먼저 적는다. 답을 듣기 전에 다음 도구가 시작될 수 있다
  const r = await post({ phase: "point", call }, ASK_MS);
  if (!r) return "";
  write(lively, id, { ...p, next: t + (r.saving ? AGAIN_MS : Number(r.wait) > 0 ? Number(r.wait) : EVERY_MS), until: r.saving ? t + HOLD_MS : 0 });
  return typeof r.record === "string" && !again ? r.record : "";
}
