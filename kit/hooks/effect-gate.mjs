// #6704 — 중앙이 이어받을 수 있는 세션에서, **바깥에 쓰는 동작**마다 시작과 끝을 중앙에 먼저 적는다. run-custom 이 도구 호출 앞뒤에 부른다.
//  사람의 컴퓨터가 갑자기 끊기면 대화는 마지막으로 확정한 턴으로 되돌아가고, 중앙이 하던 부탁을 다시 처리한다. 이미 보낸 메시지나 올린 커밋을
//  또 보내지 않으려면 «무엇을 시작했나» 가 중앙에 있어야 한다. 파일 수정과 읽기는 적지 않는다 — 파일은 대화와 함께 되돌아간다.
//   · 중앙에 적지 못하면 바깥에 쓰지 않는다. 적지 못한 동작은 나중에 되풀이돼도 막을 수 없다.
//   · 이어받은 자리에서 같은 동작이 다시 오면 세운다. 다른 도구로 결과를 확인했거나 사람이 다시 말한 다음에 부르면 지나간다.
//   · 문구나 옵션이 달라졌어도 같은 도구로 시작한 것이 남아 있으면 처음 한 번은 세우고 그것을 보여 준다. 같은 일인지는 AI 가 가린다.
//  평소 세션은 아무것도 하지 않는다. 대상인지는 env 하나나 이 컴퓨터의 실행 기록 파일 하나로 안다(src/node/exec-record.ts).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import crypto from "node:crypto";

export function tracked(env, lively) {
  const id = String(env.LIVELY_SESSION_ID || "");
  if (!/^box-[A-Za-z0-9-]+$/.test(id)) return "";
  if (env.LIVELY_EFFECTS === "1") return id;
  try { const r = JSON.parse(readFileSync(join(lively, "exec", `${id}.json`), "utf8")); return r.attempt && r.leaseUntil !== null ? id : ""; }
  catch { return ""; }
}

// ── 바깥에 쓰는 동작인가 ── 모르는 것은 «쓴다» 로 본다. 잘못 넣으면 한 번 더 적을 뿐이고, 잘못 빼면 두 번 보낸다.
const LOCAL_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "Edit", "MultiEdit", "Write", "NotebookEdit", "NotebookRead", "WebFetch", "WebSearch", "Task", "Agent",
  "Skill", "ToolSearch", "TodoWrite", "TaskOutput", "TaskStop", "BashOutput", "KillShell", "Monitor", "AskUserQuestion", "EnterPlanMode", "ExitPlanMode", "EnterWorktree",
  "ExitWorktree", "LSP", "ListMcpResourcesTool", "ReadMcpResourceTool", "apply_patch", "update_plan", "view_image", "write_stdin"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell", "shell", "shell_command", "local_shell", "exec_command", "run_terminal_cmd", "run_shell_command"]);
const READS = /(?:^|[_-])(?:get|list|search|read|fetch|query|find|grep|view|status|whoami|describe|inspect|show|check|count|diff|history|preview|lookup|screenshot|snapshot)(?:[_-]|$)/i;
// 읽는 말과 쓰는 말이 함께 있으면(create-view, status_set, post_status) 쓰는 도구다.
const CHANGES = new RegExp("(?:^|[_-])(?:" + ("create set send post put add insert update upsert edit write save append patch delete remove trash purge archive restore move rename copy duplicate upload submit "
  + "publish deploy release reply forward comment react notify invite assign share grant revoke approve reject resolve close reopen merge run start stop cancel trigger execute schedule install enable "
  + "disable connect disconnect link unlink attach detach label unlabel mark unmark import apply record propose mint").replaceAll(" ", "|") + ")(?:[_-]|$)", "i");
const LOCAL_CMD = new Set(("cd ls pwd cat head tail less more wc sort uniq cut tr awk sed grep egrep fgrep rg ag find fd tree stat file du df echo printf true false test [ [[ sleep date which "
  + "type command export set unset mkdir rmdir touch cp mv rm ln chmod chown tar zip unzip gzip gunzip diff patch cmp md5 md5sum shasum sha256sum jq yq tee basename dirname realpath readlink seq "
  + "ps top kill pkill lsof uname hostname whoami id for while until do done if then else elif fi case esac return exit wait read local declare "
  + "tsc eslint prettier biome vitest jest mocha pytest ruff mypy black gofmt rustc rustfmt javac").split(" "));
// 모르는 하위 명령은 별칭일 수 있다. 바깥 저장소에 쓰지 않는 것만 적는다.
const LOCAL_GIT = new Set(("add am annotate apply archive bisect blame branch bundle cat-file check-attr check-ignore checkout cherry cherry-pick clean clone commit commit-tree config count-objects "
  + "describe diff diff-files diff-index diff-tree fetch for-each-ref format-patch fsck gc grep hash-object help init log ls-files ls-remote ls-tree maintenance merge merge-base merge-file merge-tree mv "
  + "name-rev notes pack-refs prune pull range-diff read-tree rebase reflog remote repack replace rerere reset restore rev-list rev-parse revert rm shortlog show show-branch show-ref sparse-checkout "
  + "stash status submodule switch symbolic-ref tag update-index update-ref var verify-commit version whatchanged worktree write-tree").split(" "));
function gitSub(rest) {
  let i = 0;
  while (rest[i]?.startsWith("-")) i += /^(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix)$/.test(rest[i]) ? 2 : 1;   // 하위 명령 앞의 전역 옵션
  return i;
}
function localGit(rest) {
  const i = gitSub(rest), sub = rest[i] ?? "", more = rest.slice(i + 1).join(" ");
  return !sub || LOCAL_GIT.has(sub) && !/(?:^|\s)(?:foreach|run|--exec|-x)(?:\s|=|$)/.test(more);
}
const RUNNER = /^(?:npm|pnpm|yarn|bun)$/, WRITES_OUT = /deploy|release|publish|push|migrat|seed|send|upload|sync/i;
/** curl · wget 이 무언가를 보내나. 짧은 옵션은 붙여 쓴다(-sXDELETE, -sd x). */
function httpWrites(rest) {
  const reads = (m) => /^(?:GET|HEAD|OPTIONS)$/i.test(m ?? "");
  return rest.some((w, i) => {
    if (/^--(?:data|json|form|upload-file|post|body)/.test(w)) return true;
    const long = /^--(?:request|method)(?:=(.*))?$/.exec(w);
    if (long) return !reads(long[1] ?? rest[i + 1]);
    const [, flag, value] = /^-[a-zA-Z]*?([XdFTHoOuAbemcKwxEYyzrCDtUPQ])(.*)$/.exec(w) ?? [];
    return flag === "X" ? !reads(value || rest[i + 1]) : /^[dFT]$/.test(flag ?? "");
  });
}
function localStep(words) {
  const [cmd = "", ...rest] = words, sub = rest.find((w) => !w.startsWith("-")) ?? "", line = rest.join(" "), goals = rest.filter((w) => !w.startsWith("-")).join(" ");
  const name = cmd.split("/").pop();
  if (name === "find") return !/-(?:exec|execdir|ok|delete)\b/.test(line) || /-delete\b/.test(line);
  if (LOCAL_CMD.has(name)) return true;
  if (name === "git") return localGit(rest);
  if (RUNNER.test(name)) return !/^(?:publish|unpublish|deprecate|dist-tag|owner|access|dlx|exec|x)$/.test(sub) && !WRITES_OUT.test(goals);
  if (name === "node") return /^--(?:test|check)\b/.test(rest[0] ?? "") || rest[0] === "-v" || rest[0] === "--version";
  if (name === "curl" || name === "wget") return !httpWrites(rest);
  if (name === "make" || name === "cargo" || name === "go" || name === "mvn" || name === "gradle" || name === "gradlew" || name === "swift" || name === "xcodebuild")
    return !WRITES_OUT.test(goals) && !(name === "cargo" && sub === "run") && !(name === "go" && sub === "run");
  return false;
}
// 하위 명령이 하는 일을 정하는 도구. 그 밖에는 이름까지만 본다. 하위 명령 앞에 값을 받는 옵션이 올 수 있다(kubectl -n prod apply).
const BY_SUB = new Set("gh glab npm pnpm yarn bun docker kubectl helm aws gcloud az terraform fly flyctl vercel netlify heroku supabase wrangler make cargo go".split(" "));
const TAKES = /^(?:-[nRCHf]|--(?:profile|context|namespace|region|repo|prefix|project|cluster|kubeconfig|cwd|dir|directory|filter|host|file|account|subscription|config))$/;
/** 명령의 이름. 인자가 달라도 같은 일일 수 있는지 견줄 때 쓴다. */
function kindOf([cmd, ...rest]) {
  const name = cmd.split("/").pop(), sub = name === "git" ? rest[gitSub(rest)] : BY_SUB.has(name) ? rest.find((w, i) => !w.startsWith("-") && !TAKES.test(rest[i - 1] ?? "")) : "";
  return (sub ? `${name} ${sub}` : name).slice(0, 80);
}
/** 따옴표 안의 글은 Q 로 바꾸고 주석은 지운다. 주석 속의 따옴표가 다음 줄의 명령을 삼키지 않게 한 글자씩 본다. 닫히지 않은 따옴표면 null. */
function plain(line) {
  let out = "";
  for (let i = 0; i < line.length;) {
    const c = line[i];
    if (c === "\\") { out += line[i + 1] === "\n" ? " " : "Q"; i += 2; }
    else if (c === "'" || c === '"') {
      let end = i + 1;
      while (end < line.length && line[end] !== c) end += c === '"' && line[end] === "\\" ? 2 : 1;
      if (end >= line.length) return null;
      out += "Q"; i = end + 1;
    } else if (c === "#" && (!i || /[\s;|&(]/.test(line[i - 1]))) { const end = line.indexOf("\n", i); i = end < 0 ? line.length : end; }
    else { out += c; i++; }
  }
  return out.replace(/\d*[<>]&\d?-?|&>>?/g, " ");   // 2>&1 같은 돌림은 명령을 나누지 않는다
}
export const shellWritesOut = (command) => outSteps(command).length > 0;
/** 바깥에 쓰는 명령들의 이름. 읽어 내지 못한 명령은 «쓴다» 로 보고 셸이라고만 한다. */
export function outSteps(command) {
  // 여러 줄 입력(<<EOF)의 본문은 명령이 아니다. 명령 치환 안의 명령은 따로 본다. 안쪽부터 하나씩 꺼낸다.
  let line = String(command).replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|$)/g, "$3 ");
  const lines = [];
  for (let m; (m = /\$\(([^()]*)\)|<\(([^()]*)\)|`([^`]*)`/.exec(line)); line = line.slice(0, m.index) + "X" + line.slice(m.index + m[0].length)) lines.push(m[1] ?? m[2] ?? m[3]);
  // 따옴표 안의 글을 명령으로 돌리는 것(bash -c, ssh)은 이름에서 이미 «쓴다» 다.
  const parts = [line, ...lines].map(plain);
  if (parts.includes(null)) return ["shell"];
  const kinds = new Set();
  for (const s of parts.flatMap((l) => l.split(/&&|\|\||[;|\n&]/)).map((x) => x.trim()).filter(Boolean)) {
    const words = s.replace(/^[({\s]+/, "").split(/\s+/);
    while (words.length && (/^\w+=/.test(words[0]) || /^(?:sudo|time|nohup|env|command|exec|then|do|else|!)$/.test(words[0]))) words.shift();
    if (words.length && !/^[)}]/.test(words[0]) && !localStep(words)) kinds.add(kindOf(words));
  }
  return [...kinds];
}
const shellOf = (input) => { const i = input.tool_input ?? input.toolInput ?? {}; const c = i.command ?? i.cmd; return Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : ""; };
/** null = 적을 것 없음. 아니면 그 동작의 지문, 사람이 읽을 이름, 도구나 명령의 이름들. */
export function outward(input) {
  const tool = String(input.tool_name || input.toolName || "");
  if (!tool || LOCAL_TOOLS.has(tool)) return null;
  const hash = (v) => crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex");
  if (SHELL_TOOLS.has(tool)) {
    const cmd = shellOf(input).trim(), kinds = cmd ? outSteps(cmd) : [];
    return kinds.length ? { digest: hash(["shell", cmd]), label: cmd.slice(0, 160), kinds } : null;
  }
  const bare = tool.split("__").pop(), name = bare.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
  if (READS.test(name) && !CHANGES.test(name)) return null;
  const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
  return { digest: hash([tool, sorted(input.tool_input ?? input.toolInput ?? null)]), label: bare, kinds: [bare] };
}

// ── 앞뒤에서 부르기 ──
const callOf = (input, digest) => String(input.tool_use_id || input.toolUseId || input.call_id || `${input.turn_id ?? ""}:${digest}`).slice(0, 200);
const heldFile = (lively, id) => join(lively, "exec", `${id}.held`);
const readHeld = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return {}; } };
const writeHeld = (lively, f, held) => { if (Object.keys(held).length) { mkdirSync(join(lively, "exec"), { recursive: true, mode: 0o700 }); writeFileSync(f, JSON.stringify(held), { mode: 0o600 }); } else rmSync(f, { force: true }); };
const clock = (ms) => new Date(ms).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });

const OFFLINE = "[라이블리] 중앙 서버와 연결이 끊겨 바깥에 쓰는 이 동작을 보류했습니다. 파일 수정과 읽기는 계속할 수 있습니다. 잠시 뒤 같은 동작을 다시 시도하세요.";
const MOVED = "[라이블리] 이 세션은 다른 컴퓨터에서 이어지고 있습니다. 이 자리에서는 더 쓰지 않습니다.";
const holdText = (r) => (r.done
  ? `[라이블리] 연결이 끊기기 전에 같은 동작을 이미 실행했습니다(${clock(r.at)}, 끝남). 그대로 다시 하면 두 번 반영됩니다.`
  : `[라이블리] 연결이 끊기기 직전에 같은 동작을 시작했는데(${clock(r.at)}) 끝났는지 알 수 없습니다. 이미 반영됐을 수 있습니다.`)
  + " 먼저 결과가 있는지 확인하세요. 있으면 건너뛰세요. 확인한 뒤에도 필요하면 같은 동작을 다시 요청하면 실행합니다. 확인할 방법이 없으면 하지 말고 사용자에게 알려 주세요.";

const alikeText = (list) => `[라이블리] 연결이 끊기기 전에 같은 도구로 시작한 동작이 있습니다.\n${list.map((x) => `- ${x.label} (${clock(x.at)}, ${x.done ? "끝남" : "끝났는지 모름"})`).join("\n")}\n`
  + "지금 하려는 것이 이 가운데 하나와 같은 일이면 먼저 결과가 있는지 확인하고, 있으면 건너뛰세요. 확인할 방법이 없으면 하지 말고 사용자에게 알려 주세요. 다른 일이면 그대로 다시 요청하면 실행합니다.";

const askText = (r) => `[라이블리] 연결이 끊길 때(${clock(r.at)}) 앞 컴퓨터에서 승인을 기다리던 동작입니다. 그 컴퓨터에서 이미 승인했다면 결과부터 확인하세요.`;

/**
 * 도구를 부르기 직전. deny 면 그 까닭으로 막고, ask 면 그 까닭을 붙여 사람에게 묻는다. null 이면 그대로 지나간다.
 * @param post (body, timeoutMs) => 중앙의 답(JSON) · 닿지 못하면 null
 * @param by 이때까지는 답해야 한다
 */
export async function before(input, { env, lively, post, quiet = false, by = Infinity, pause = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const id = tracked(env, lively);
  if (!id) return null;
  const e = outward(input), file = heldFile(lively, id), held = readHeld(file);
  // held 의 값은 true(확인할 틈이 있었다) 또는 세운 때의 턴이다. 다른 도구를 썼거나, 세운 뒤에 사람이 다시 말했으면 확인한 것으로 본다.
  const others = Object.keys(held).filter((d) => d !== e?.digest), turn = String(input.prompt_id || input.turn_id || "");
  if (others.some((d) => held[d] !== true)) { for (const d of others) held[d] = true; writeHeld(lively, file, held); }
  if (!e) return null;
  const checked = e.digest in held && (held[e.digest] === true || held[e.digest] !== turn);
  const body = { phase: "begin", call: callOf(input, e.digest), digest: e.digest, label: quiet ? "" : e.label, kinds: e.kinds, checked, ...(quiet ? { quiet: true } : {}) };
  let r = null;
  for (const wait of [0, 1_000, 2_500]) {
    if (wait && Date.now() + wait + 2_000 > by) break;   // 하네스가 이 훅을 끊기 전에 답해야 한다. 끊기면 막지 못한다
    if (wait) await pause(wait);
    if ((r = await post(body, 2_000))) break;
  }
  if (!r) return { deny: OFFLINE };
  if (r.go !== false) { if (e.digest in held) { delete held[e.digest]; writeHeld(lively, file, held); } return r.ask ? { ask: askText(r.ask) } : null; }
  if (r.moved) return { deny: MOVED };
  if (r.alike) return { deny: alikeText(r.alike) };
  held[e.digest] = turn;
  writeHeld(lively, file, held);
  return { deny: holdText(r) };
}
/**
 * 도구가 끝난 직후. 적지 못해도 턴이 끝날 때 중앙이 정리한다. 백그라운드로 띄운 명령은 이때 막 시작한 것이고, 하위 에이전트가 한 일은 본 대화가
 *  아직 모른다. 끝났다고 적으면 끊겼을 때 되풀이를 막지 못하므로 적지 않는다. 남은 작업 없이 턴이 끝나면 중앙이 함께 닫는다.
 *  도는 사이 사람의 말이 오거나 시간이 넘으면 하네스가 명령을 백그라운드로 옮기고 도구를 끝낸다. 그때는 결과에 backgroundTaskId 가 실린다.
 */
export async function after(input, { env, lively, post }) {
  const id = tracked(env, lively), e = id && outward(input);
  if (e && (input.agent_id || (input.tool_input ?? input.toolInput)?.run_in_background === true || (input.tool_response ?? input.toolResponse)?.backgroundTaskId)) return;
  if (e) await post({ phase: "end", call: callOf(input, e.digest) }, 1_200);
}
