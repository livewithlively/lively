// org_hook(event=UserPromptSubmit, harness=all) — 미연결 실행 세션의 첫 실질 지시로 프로젝트를 만들고 DB에 붙인다.
// cwd의 project.json은 보지 않는다. 관리형 세션은 LIVELY_SESSION_ID, 외부 Codex는 훅 stdin session_id가 신원이다.
// `lively run <프로젝트#>` 로 연 세션(LIVELY_RUN_PROJECT)은 새로 만들지 않고 그 프로젝트에 붙인다.
// 갈라진 대화(/branch · 다른 계정으로 이어받기)는 원래 대화의 프로젝트를 잇는다(러너가 lively_parent_session 으로 알려 준다).
// 어떤 실패든 무출력 exit 0. 생성 후 바인딩 실패 시 방금 만든 프로젝트만 휴지통으로 보내고 다음 턴에 재시도한다.
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";

const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FLAG_DIR = path.join(os.tmpdir(), "lively-hooks");
// project-agents-inject 의 MAX_INJECT 와 같다. 그 훅이 여기서 받은 답을 그대로 싣는다.
const ROOM = ["claude", "cursor"].includes(process.env.LIVELY_HARNESS || "claude") ? 8300 : 24 * 1024;
// 임시 이름 길이 — 28자(#2031). 종전 70자는 지시문 한 문장을 통째로 보드·사이드바에 걸었고, 그게 사람 눈에
//  "프로젝트 이름이 내가 시킨 말 그대로"로 보인 자리다(2026-08-26 실측: 자동생성 63건 중 49건이 그 상태, 평균 46자).
//  ⚠ 서버 선생성 경로(src/v6/project-name.ts shellNameFromPrompt)와 **같은 계약** — 한쪽만 바꾸면 같은 지시가
//   입구(홈 입력창 / 외부 하네스 훅)에 따라 다른 이름을 갖는다.
const MAX_TITLE = 28;
const MAX_BODY = 3500;
const FETCH_MS = 5000;
// 러너는 LIVELY_HOOK_TIMEOUT_MS 에 이 훅을 강제 종료한다 — 그 전에 스스로 끝나야 플래그를 되돌리고 결과를 말할 수 있다.
const DEADLINE = Date.now() + (Number(process.env.LIVELY_HOOK_TIMEOUT_MS) || 8000) - 700;
const CREATE_MIN_MS = 1000;
const RECHECK_MS = 1500;   // 만들기 응답을 못 받았을 때 «그래도 붙었나» 를 되묻는 데 남겨 두는 시간
const budget = (reserve = 0) => Math.max(200, Math.min(FETCH_MS, DEADLINE - Date.now() - reserve));
const AUTO_MARK = "<!-- lively:auto-created-from-first-prompt -->";

// #2162 — **사람의 작업 세션인가.** 서버가 pane 에 실어 준 종류(LIVELY_SESSION_KIND)를 본다.
//  종전엔 훅마다 `LIVELY_TASK_WS`(위탁 워커의 작업 폴더 — 종류를 말하라고 있는 값이 아니다)를 스니핑했고,
//  그래서 새 기계 세션 경로가 생길 때마다 가드를 잊었다(#1979 에서 두 번). 서버가 아는 종류는 이제 kind 하나로 본다 —
//  그 앞에 하네스가 스스로 밝히는 비대화형 표식(CLAUDE_CODE_ENTRYPOINT)이 한 겹 더 있다(아래 첫 줄).
//  ⚠ 폴백 — kind 가 없는 세션(이 축 이전에 뜬 것)은 `LIVELY_TASK_WS` 로 한 번 더 본다. 그것도 없으면
//   **사람 세션으로 본다**: 기계로 오인하면 사람의 세션이 조용히 기능을 잃는다(훨씬 나쁘다).
function isWorkSessionEnv(env) {
  // 비대화형 Claude Code(`claude -p` = sdk-cli · Agent SDK = sdk-ts/sdk-py)는 사람의 작업 세션이 아니다.
  //  크론·SessionEnd 훅이 띄우는 자식은 kind 를 안 달고 오거나 부모의 kind=human 을 상속하므로 kind 보다 먼저 본다.
  //  이 가드가 없으면 스크립트 실행 1회 = 프로젝트 1개다(실측: 한 조직 30일 자동 생성의 58%).
  //  ⚠ 알려진 한계 — 대화 런타임(chat 모드, claude-chat-runtime.ts)도 사람 세션을 `--print` 로 띄우므로 여기 걸린다.
  //   그 자식엔 LIVELY_SESSION_ID 가 없어 종전에도 이 훅의 바인딩이 닿았는지는 미실측이다. chat 모드에서
  //   자동 생성이 필요해지면 게이트웨이가 그 자식에 사람 표식을 실어 이 줄보다 먼저 보게 한다.
  if (/^sdk-/.test(String(env.CLAUDE_CODE_ENTRYPOINT || "").trim())) return false;
  const kind = String(env.LIVELY_SESSION_KIND || "").trim().toLowerCase();
  if (kind) return kind === "human";
  return !String(env.LIVELY_TASK_WS || "").trim();   // 구 세션 폴백
}

const readStdin = () => new Promise((resolve) => {
  let d = "", done = false; const fin = () => { if (!done) { done = true; resolve(d); } };
  try {
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { d += c; if (d.length > 262144) fin(); });
    process.stdin.on("end", fin); process.stdin.on("error", fin); setTimeout(fin, 600);
  } catch { fin(); }
});

function executionSessionId(input = {}, env = process.env) {
  const direct = String(env.LIVELY_SESSION_ID || "").trim();
  if (direct && SID_RE.test(direct)) return direct;
  const native = String(input.session_id || input.sessionId || "").trim();
  // 러너 규약(harness-registry.resolveHarness)과 같이 미지정=claude — 외부 Claude Code(--harness 없는 배선)도 실행 ID 를 갖는다.
  const harness = String(env.LIVELY_HARNESS || "claude").trim().toLowerCase();
  if (native && harness === "codex" && SID_RE.test(`codex-${native}`)) return `codex-${native}`;
  if (native && harness === "cursor" && SID_RE.test(`cursor-${native}`)) return `cursor-${native}`;   // #4927 cursor-adapter
  if (native && harness === "claude" && SID_RE.test(`claude-${native}`)) return `claude-${native}`;
  const codex = String(env.CODEX_THREAD_ID || env.CODEX_SESSION_ID || "").trim();
  if (codex && SID_RE.test(`codex-${codex}`)) return `codex-${codex}`;
  const claude = String(env.CLAUDE_SESSION_ID || "").trim();
  if (claude && SID_RE.test(`claude-${claude}`)) return `claude-${claude}`;
  return null;
}

export function titleFrom(prompt) {
  const line = String(prompt ?? "").split(/\r?\n/).map((s) => s.trim()).find((s) => s) || String(prompt ?? "").trim();
  const first = line.replace(/https?:\/\/\S+/g, " ").trim() || line;
  // 한 줄로 접고 끝의 문장부호를 뗀다 — 잘린 자리에 남는 `?`·`.` 는 이름이 아니라 문장의 흔적이다.
  const title = first.replace(/\s+/g, " ").trim().replace(/[.。!?？…]+$/, "").trim();
  return title.length > MAX_TITLE ? title.slice(0, MAX_TITLE - 1).trimEnd() + "…" : title;
}

// `lively run <프로젝트#>` 가 하네스에 실어 준 프로젝트 번호(work.mjs 의 LIVELY_RUN_PROJECT). 없거나 잡값이면 0.
//  사람이 «이 프로젝트에서 열겠다» 고 **명령으로 고른 값**이다 — cwd 의 표식(.lively/project.json)을 다시 읽는 것이 아니다
//  (표식은 폴더에 남아 다른 세션까지 끌고 가지만, 이 값은 그 명령이 띄운 프로세스에만 실린다).
export function runProjectId(env = process.env) {
  const raw = String(env.LIVELY_RUN_PROJECT || "").trim();
  return /^[1-9]\d{0,11}$/.test(raw) ? Number(raw) : 0;
}

// request 와 같되 HTTP 상태까지 돌려준다 — { ok, status(0 = 못 닿음·시간 초과), json }.
async function requestStatus(base, token, executionId, url, method, body, reserve = 0) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), budget(reserve));
  try {
    const res = await fetch(base + url, {
      method, signal: ctl.signal,
      headers: {
        authorization: "Bearer " + token, "x-lively-session": executionId, "content-type": "application/json",
        ...(String(process.env.LVLY_TENANT_SLUG || "").trim() ? { "x-lively-workspace": String(process.env.LVLY_TENANT_SLUG).trim() } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let json = null; try { json = await res.json(); } catch { /* 본문 없음 */ }
    return { ok: res.ok, status: res.status, json };
  } catch { return { ok: false, status: 0, json: null }; } finally { clearTimeout(t); }
}

async function request(base, token, executionId, url, method = "GET", body) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), budget());
  try {
    const res = await fetch(base + url, {
      method, signal: ctl.signal,
      headers: {
        authorization: "Bearer " + token, "x-lively-session": executionId,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(String(process.env.LVLY_TENANT_SLUG || "").trim() ? { "x-lively-workspace": String(process.env.LVLY_TENANT_SLUG).trim() } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; } finally { clearTimeout(t); }
}

(async () => {
  if (process.env.LIVELY_OFF === "1" || process.env.LIVELY_HOOKS_OFF === "1") return;
  if (String(process.env.LIVELY_MODE || "").trim().toLowerCase() === "readonly") return;
  // ⚠ **위탁(task) 세션은 제외한다**(#1979 항목4 · 프로덕션 실측 2026-08-25~27).
  //  위탁 워커(spawnTaskSession)는 자기 LIVELY_SESSION_ID 를 제대로 실어 **정상 세션으로** 뜬다 — env 상속
  //  문제가 아니다. 문제는 그 세션의 **첫 프롬프트가 서버가 조립한 시스템 프롬프트**라는 것이고, 이 훅은 그걸
  //  사람의 첫 지시와 구별할 수 없다. 그래서 배치 1회에 프로젝트 1개가 생겼다:
  //    #2019 «이 사람이 방금 라이블리에 올린 파일 목록입니다…»(welcome.ts analyzePrompt)
  //    #2123 «도메인맵 미분류 매핑» · #2152 «내 컴퓨터 자료 증류 배치»(distill·map 크론)
  //  10분 주기 증류 크론만으로도 하루 100건대가 쌓인다.
  //  ⚠ 이 가드가 **의도된 바인딩을 깨지 않는 이유**: 프로젝트에 명시 바인딩된 위탁(delegate_run 등)은 아래
  //   project-context 조회에서 `found && project_id>0` 으로 이미 조기 return 한다. 즉 가드가 막는 것은
  //   **소속 없는 위탁이 새 프로젝트를 만드는 것** 하나뿐이다.
  //  ⚠ **서버가 아는 종류는 kind 하나로 본다**(#2162 — 하네스의 비대화형 표식은 isWorkSessionEnv 첫 줄). 종전엔 `LIVELY_TASK_WS`(위탁 워커의 **작업 폴더** — 종류를 말하라고
  //   있는 값이 아니다)를 스니핑했는데, 그러면 새 기계 세션 경로가 생길 때마다 여기 조건을 더하는 걸 잊어도
  //   아무 신호가 없다. 실제로 #1979 에서 두 번 잊었다.
  if (!isWorkSessionEnv(process.env)) return;
  const stdinData = await readStdin();
  let input = {}; try { input = JSON.parse(stdinData || "{}"); } catch { return; }
  if (process.env.LIVELY_RUN_NESTED === "1" || input?.agent_id || input?.agentId) return;
  const executionId = executionSessionId(input);
  if (!executionId) return;
  const prompt = String(input.prompt || "").trim();
  // 길이로 거르지 않는다(2026-08-25 상민님 지적): 종전 12자 게이트는 "제목 재료가 되나"를 본 것인데, 짧은 말만
  //  주고받는 세션은 **영영 프로젝트가 안 생겼다**(플래그를 안 쓰고 미루므로 다음 프롬프트에 다시 보지만, 계속
  //  짧으면 계속 미뤄진다). 귀속은 기본값이어야 한다 — 짧은 제목은 정련(project-bind-nudge)이 고친다.
  //  슬래시·뱅·하네스 주입물만 미룬다(사람의 지시가 아니다 — 플래그를 소모하지 않으므로 다음 프롬프트에 다시 본다).
  const createOk = !!prompt && !input.lively_prompt_injected && !(prompt.startsWith("/") || prompt.startsWith("!") || prompt.startsWith("<"));
  // `lively run <프로젝트#>` 로 연 세션은 붙일 프로젝트가 이미 정해져 있다 — 제목 재료(사람의 지시)를 기다릴 까닭이 없다.
  const runPid = runProjectId(process.env);
  if (!createOk && !runPid) return;

  const HOME = process.env.LIVELY_HOME || os.homedir();
  const readLocal = (rel) => { try { return fs.readFileSync(path.join(HOME, ".lively", rel), "utf8").trim() || null; } catch { return null; } };
  const token = String(process.env.LIVELY_TOKEN || "").trim() || readLocal("token");
  if (!token) return;
  let base = String(process.env.LIVELY_GATEWAY_URL || "").trim() || readLocal("gateway-url") || "http://localhost:8080";
  base = base.replace(/\/?(mcp)?\/*$/i, "").replace(/\/+$/, "");

  //  content=0 — 이 훅은 «붙었나» 만 본다(found · project_id · revision). 본문을 청하면 서버가 매 지시마다 AGENTS.md 를 다시 맞추고
//   읽어 보낸다(매니지드 실측 0.99초 · #6793). 본문은 project-agents-inject 가 revision 이 바뀐 턴에만 받는다.
  //  러너가 나눠 쓸 자리(LIVELY_HOOK_TURN_FILE)를 주면 뒤 훅들(자료 받기 · 규칙 싣기 · 올리기)이 물을 것까지 **한 번에** 물어 거기 둔다(#6793) —
  //   종전엔 같은 답을 넷이 차례로 물어 지시마다 0.3초가 더 붙었다. 그때는 본문도 청하되 project-agents-inject 와 같은 knownRevision 을 줘서
  //   소속이 그대로인 턴엔 서버가 본문을 만들지 않는다. 이미 붙은 세션일 때만 둔다 — 아래에서 새로 붙이면 답이 달라진다.
  const turnFile = String(process.env.LIVELY_HOOK_TURN_FILE || "").trim();
  const node = String(process.env.LIVELY_NODE_ID || "");
  // project-agents-inject 와 같은 판을 묻는다. 압축 뒤에는 앞선 판을 보관한 채 본문을 다시 받는다.
  const tenant = String(process.env.LVLY_TENANT_SLUG || "").trim();
  const scope = createHash("sha256").update(JSON.stringify([base, tenant, executionId])).digest("hex");
  const statePath = path.join(FLAG_DIR, `${scope}.projagents`);
  const refresh = fs.existsSync(statePath + ".refresh");
  const known = refresh ? -1 : (() => {
    try { const r = JSON.parse(fs.readFileSync(statePath, "utf8"))?.revision; return Number.isSafeInteger(r) ? r : -1; }
    catch { return -1; }
  })();
  //  본문까지 청했는데도 revision 이 안 적힌 세션 = 규칙을 싣는 훅이 없는 조직이다 → 다음 지시부터 본문을 청하지 않는다(매니지드 0.99초).
  //   그때 두는 답은 known 을 비워, 그 훅이 나중에 켜져도 본문 없는 답을 쓰지 않고 직접 묻게 한다.
  const askedFile = path.join(FLAG_DIR, `${scope}.projasked`);
  const light = known < 0 && fs.existsSync(askedFile);
  const current = await request(base, token, executionId, `/api/ui/execution-sessions/${encodeURIComponent(executionId)}/project-context`
    + (turnFile ? `?knownRevision=${known}&node=${encodeURIComponent(node)}${light ? "&content=0" : `&room=${ROOM}`}${refresh ? "&refresh=1" : ""}` : "?knownRevision=-1&content=0"));
  if (!current) return;
  if (current.found && Number(current.project_id) > 0) {
    if (turnFile) {
      try { fs.writeFileSync(turnFile, JSON.stringify({ scope, exec: executionId, node, known: light ? null : known, body: current }), { mode: 0o600 }); } catch { /* 뒤 훅이 직접 묻는다 */ }
      if (known < 0 && !light) { try { fs.writeFileSync(askedFile, "1", { mode: 0o600 }); } catch { /* 다음 지시에 한 번 더 청할 뿐이다 */ } }
    }
    return;
  }

  // ── `lively run <프로젝트#>` 로 연 세션 — 새로 만들지 않고 **그 프로젝트에 붙인다** ──────────────────
  //  종전엔 이 훅이 DB 소속만 봐서, `lively run 123` 으로 연 로컬 세션(소속 행이 아직 없다)의 첫 지시에 임시 프로젝트를
  //  새로 만들어 붙였다 — 사람은 123 에서 연다고 했는데 세션은 딴 프로젝트에 서고, 매번 세션을 옮기고 임시 프로젝트를 지워야 했다.
  //  · 소속 행이 **한 번도 없던** 세션만(found:false). 사람이 일부러 뗀 세션(found:true · 프로젝트 없음)을 다시 끌어오지 않는다.
  //  · 서버가 거절하면(403 공개범위 밖 · 404 없는 프로젝트 등) 표식을 남기고 종전 경로(새 프로젝트)로 간다 — 같은 거절을 매 턴 되풀이하지 않는다.
  //  · 못 닿았으면(시간 초과 · 5xx) 이번 턴은 아무것도 하지 않는다 — 다음 프롬프트에 다시 붙여 본다(임시 프로젝트를 만들지 않는다).
  if (runPid && !current.found) {
    const refused = path.join(FLAG_DIR, `${executionId}.runbind-refused`);
    if (!fs.existsSync(refused)) {
      const r = await requestStatus(base, token, executionId, `/api/ui/terminal/sessions/${encodeURIComponent(executionId)}/project`, "POST", { projectId: runPid });
      if (r.ok && r.json?.ok) {
        process.stdout.write(
          `[라이블리] 이 세션은 \`lively run ${runPid}\` 로 열려 **프로젝트 #${runPid}** 에 붙였습니다 — ` +
          `여기서 남기는 지식·작업기록이 #${runPid} 에 귀속됩니다. 새 프로젝트를 만들지 마세요.\n`);
        return;
      }
      if (!(r.status >= 400 && r.status < 500)) return;
      try { fs.mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(refused, String(r.status)); } catch { /* 못 남기면 다음 턴에 한 번 더 물을 뿐이다 */ }
    }
  }
  // ── 갈라진 대화 — 원래 대화의 프로젝트를 잇는다 ──────────────────────────────────────────
  const parent = String(input.lively_parent_session || "");
  if (!current.found && SID_RE.test(parent) && parent !== executionId) {
    const from = await requestStatus(base, token, parent, `/api/ui/execution-sessions/${encodeURIComponent(parent)}/project-context?knownRevision=-1&content=0`, "GET");
    if (!from.ok && !(from.status >= 400 && from.status < 500)) return;   // 못 닿음 — 새로 만들지 않고 다음 턴에 다시 본다
    const pid = Number(from.json?.project_id);
    if (Number.isInteger(pid) && pid > 0) {
      const r = await requestStatus(base, token, executionId, `/api/ui/terminal/sessions/${encodeURIComponent(executionId)}/project`, "POST", { projectId: pid });
      if (r.ok && r.json?.ok) {
        process.stdout.write(
          `[라이블리] 이 대화는 다른 대화에서 이어진 것이라 그 대화의 **프로젝트 #${pid}** 에 붙였습니다 — ` +
          `여기서 남기는 지식·작업기록이 #${pid} 에 귀속됩니다. 새 프로젝트를 만들지 마세요.\n`);
        return;
      }
      if (!(r.status >= 400 && r.status < 500)) return;
    }
  }
  if (!createOk) return;

  if (DEADLINE - Date.now() < CREATE_MIN_MS + RECHECK_MS) return;   // 플래그를 쓴 채 강제 종료되면 이 세션은 다시 만들지 못한다
  // revision별 single-flight. 예전 성공 플래그가 detach 뒤의 새 미연결 epoch까지 영구 차단하면 안 된다.
  const revision = Number.isSafeInteger(Number(current.revision)) && Number(current.revision) >= 0 ? Number(current.revision) : 0;
  const flag = path.join(FLAG_DIR, `${executionId}.${revision}.projauto`);
  try { if (fs.existsSync(flag)) return; fs.mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(flag, "", { flag: "wx" }); }
  catch { return; }
  const undo = () => { try { fs.unlinkSync(flag); } catch { /* 없음 */ } };
  const title = titleFrom(prompt);
  const description = [
    "> ⚙ 세션의 첫 지시에서 **자동 생성**된 프로젝트입니다 — 제목·본문·분류는 작업이 구체화되면 보강됩니다.",
    "", "## 첫 지시(원문)", "", prompt.length > MAX_BODY ? prompt.slice(0, MAX_BODY) + "\n\n…(이하 생략)" : prompt, "", AUTO_MARK,
  ].join("\n");
  //  게이트웨이가 만들면서 붙인다(bound) — 응답이 끊겨도 소속은 서버에 남으므로 되묻는다. bound 를 모르는 옛 게이트웨이면 아래에서 따로 붙인다.
  const made = await requestStatus(base, token, executionId, "/api/ui/v6/projects", "POST", { name: title, description }, RECHECK_MS);
  let pid = Number(made.json?.project?.id);
  let bound = made.ok && made.json?.bound === true;
  if (bound && made.json?.created === false) return;   // 이미 붙어 있던 프로젝트 — 맥락 주입 훅이 알린다
  if (made.status === 0) {
    const now = await request(base, token, executionId, `/api/ui/execution-sessions/${encodeURIComponent(executionId)}/project-context?knownRevision=-1&content=0`);
    pid = Number(now?.project_id);
    bound = pid > 0;
  }
  if (!Number.isInteger(pid) || pid <= 0) { undo(); return; }
  if (!bound) {
    const b = await request(base, token, executionId, `/api/ui/terminal/sessions/${encodeURIComponent(executionId)}/project`, "POST", { projectId: pid });
    if (!b?.ok) {
      await request(base, token, executionId, `/api/ui/v6/projects/${pid}/delete`, "POST", {});
      undo(); return;
    }
  }
  process.stdout.write(
    `[라이블리] 이 실행 세션은 프로젝트에 안 붙어 있어서, 방금 지시로 **프로젝트 #${pid}** 를 만들고 붙였습니다 — ` +
    `cwd와 무관하게 여기서 남기는 지식·작업기록이 #${pid}에 귀속됩니다. 제목은 지시문을 자른 임시값이니 ` +
    `**무슨 일인지 드러나는 이름을 지어 \`project_rename_v6 {name: "…"}\` 로 한 번 등록하세요**(#2031 — id 는 생략, ` +
    `이 세션이 붙은 프로젝트. 이미 이름이 지어졌으면 조용히 무시됩니다). 분류·관계·지식은 작업이 구체화되면 정련하세요.\n`);
})().then(() => process.exit(0)).catch(() => process.exit(0));
