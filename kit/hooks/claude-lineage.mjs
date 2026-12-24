// 라이블리가 띄우지 않은 Claude Code 창에서 «지금 대화 id» 와 «그 대화가 갈라져 나온 원래 대화» 를 정하는 한 자리.
//
//  이런 창의 실행 세션 id 는 하네스가 준 대화 id 다(`claude-<대화 id>`). 한 창에서 대화 id 가 바뀌는데(/branch · /clear · 다른 계정으로 이어받기)
//   MCP 프록시의 env 는 옛 id 로 남는다. 그래서 러너가 훅 입력의 지금 id 를 Claude 프로세스 번호별 tmp 파일에 적고 프록시가 읽는다.
//  프로세스 번호는 재사용되므로 뜬 시각(born)이 같을 때만 믿는다.
//  원래 대화의 증거를 대화 파일 하나로 줄이지 마라 — 갈라진 직후의 첫 지시 때는 새 대화 파일이 아직 없다(2.1.358 실측).
//  /clear 는 새로 시작하겠다는 뜻이라 원래 대화가 없다.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { procInfo, readFileHead } from "./nested-run.mjs";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`, "i");
const asId = (v) => { const s = String(v ?? "").trim(); return UUID_RE.test(s) ? s.toLowerCase() : ""; };
const asPid = (v) => { const n = Number(v); return Number.isInteger(n) && n > 1 ? n : 0; };
const stateFile = (dir, pid) => join(dir, `claude-pid-${pid}.json`);
const defaultDir = () => join(tmpdir(), "lively-hooks");

/** 그 프로세스가 뜬 시각(비교용 글자열). 모르면 "" — 그러면 아무것도 적지도 믿지도 않는다. */
export function processBorn(pid, { platform = process.platform, readFile = readFileSync, run = spawnSync } = {}) {
  if (!asPid(pid)) return "";
  try {
    if (platform === "linux") {
      const stat = String(readFile(`/proc/${pid}/stat`, "utf8"));
      return stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[19] || "";
    }
    if (platform === "darwin") {
      if (process.env.LIVELY_HOST_EFFECTS === "deny" && process.env.LIVELY_HOST_EFFECTS_TEST_MODE !== "sandbox") return "";
      const r = run("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 500, env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"] });
      return r.status === 0 ? String(r.stdout || "").trim() : "";
    }
  } catch { /* 못 읽음 */ }
  return "";
}

function readState(dir, pid) {
  try {
    const s = JSON.parse(readFileSync(stateFile(dir, pid), "utf8"));
    return s && typeof s.born === "string" && s.born && asId(s.cur) ? s : null;
  } catch { return null; }
}

function writeState(dir, pid, state) {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${stateFile(dir, pid)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, stateFile(dir, pid));   // 프록시가 반쯤 쓴 글을 읽지 않게
  } catch { /* 못 적으면 종전 판정(env)으로 남는다 */ }
}

/** 대화 파일 머리의 forkedFrom(복사해 온 줄마다 붙는다). 파일이 아직 없으면 null, 있는데 표식이 없거나 못 읽으면 "". */
function forkedFromOf(transcriptPath, self, readHead) {
  if (typeof transcriptPath !== "string" || !transcriptPath) return "";
  let head;
  try { head = String(readHead(transcriptPath) || ""); } catch (e) { return e?.code === "ENOENT" ? null : ""; }
  const m = new RegExp(`"forkedFrom":\\{"sessionId":"(${UUID})"`, "i").exec(head);
  const id = asId(m?.[1]);
  return id && id !== self ? id : "";
}

function resumedFromArgs(pid, info) {
  const args = info(pid)?.args;
  if (!Array.isArray(args)) return "";
  for (let i = 1; i < args.length; i++) {
    const eq = /^--resume=(.+)$/.exec(args[i]);
    if (eq) return asId(eq[1]);
    if (args[i] === "--resume" || args[i] === "-r") return asId(args[i + 1]);
  }
  return "";
}

//  Claude 가 띄운 셸 아래 프로세스는 모두 CLAUDE_PID 를 물려받는다 — 그 값을 덮지 않는 다른 하네스의 훅이 바깥 창의 기록을 고치지 못하게 한다.
//   훅은 Claude 가 직접, 또는 셸 한 겹을 거쳐 띄운다.
export function launchedBy(pid, info = procInfo, from = process.ppid) {
  let p = from;
  for (let d = 0; d < 3 && p > 1; d++) {
    if (p === pid) return true;
    const i = info(p);
    if (!i || i.ppid === p) return false;
    p = i.ppid;
  }
  return false;
}

/**
 * 훅이 본 지금 대화를 적고, 이 대화가 갈라져 나온 원래 대화 id 를 돌려준다(없거나 모르면 "").
 *  SessionStart · UserPromptSubmit 에서 부른다. 대화가 그대로인 턴에는 파일 하나를 읽고 끝난다(프로세스를 띄우지 않는다).
 */
export function noteClaudeSession({ payload, env = process.env, dir = defaultDir(), born = processBorn, info = procInfo, readHead = readFileHead, isOwn = (p) => launchedBy(p, info) } = {}) {
  if (String(env.LIVELY_SESSION_ID || "").trim()) return "";   // 라이블리가 띄운 창은 id 가 창 단위라 대화가 바뀌어도 그대로다
  const cur = asId(payload?.session_id), pid = asPid(env.CLAUDE_PID);
  if (!cur || !pid || payload?.agent_id) return "";
  const source = payload?.hook_event_name === "SessionStart" ? String(payload.source || "") : "";
  const old = readState(dir, pid);
  if (old && old.cur === cur && (!source || source === "compact" || source === old.source)) return old.parent || "";

  if (!isOwn(pid)) return "";
  const bornAt = born(pid);
  if (!bornAt) {
    //  /clear 였다는 사실만은 남긴다 — 없으면 다음 첫 지시가 직전 대화를 원래 대화로 잡는다. 뜬 시각이 달라 프록시는 이 기록을 믿지 않는다.
    if (source === "clear") writeState(dir, pid, { born: "unknown", cur, source, parent: "" });
    return "";
  }
  const same = old && old.born === bornAt ? old : null;
  if (same && same.cur === cur) {
    const parent = source === "clear" ? "" : same.parent || "";
    writeState(dir, pid, { ...same, source, parent });
    return parent;
  }
  let parent = "";
  if (source !== "clear") {
    const forked = forkedFromOf(payload?.transcript_path, cur, readHead);
    //  대화 파일이 이미 있는데 forkedFrom 이 없으면 갈라진 것이 아니라 있던 대화를 다시 연 것이다(/resume).
    if (forked !== null) parent = forked;
    else parent = [same?.cur, asId(env.CLAUDE_CODE_SESSION_ID), resumedFromArgs(pid, info)].find((id) => id && id !== cur) || "";
  }
  writeState(dir, pid, { born: bornAt, cur, source, parent });
  return parent;
}

/** 이 Claude 프로세스의 지금 대화 id(훅이 적어 둔 것). 없거나 다른 프로세스가 남긴 것이면 "". */
export function currentClaudeSession(pid, bornAt, { dir = defaultDir() } = {}) {
  if (!asPid(pid) || !bornAt) return "";
  const s = readState(dir, pid);
  return s && s.born === bornAt ? asId(s.cur) : "";
}
