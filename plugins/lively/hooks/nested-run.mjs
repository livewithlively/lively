// 이 훅(또는 MCP 프록시)이 **사람 세션의 본 AI** 것인가, 그 세션 안에서 띄운 **안쪽 실행** 것인가 (#6123).
//
// ── 왜 ──
//  라이블리 세션(박스)은 런처가 하네스를 띄우고 env(LIVELY_SESSION_ID · LIVELY_SESSION_KIND · 토큰)를 준다. 그 AI 가 셸 도구로
//   다른 실행(`codex exec` · `claude -p`)을 띄우면 그 실행도 같은 env 를 물려받아, 우리 훅·MCP·조직 훅이 그것을 박스의 본 AI 로 착각했다
//   (2026-12-12 상민님 신고): 박스의 대화 id·단계·마지막 말을 덮고, 박스 이름을 짓고(«명령·신원 확인»), 박스의 태스크를 끝낼 수 있었다.
//  게이트웨이는 «박스 하네스와 다른 하네스» 를 가린다(src/sessions/nested-harness.ts) — 같은 하네스의 중첩(Claude 안의 `claude -p`)은 못 가린다.
//
// ── 판정 ──
//  **사람 세션(LIVELY_SESSION_KIND=human) 안에서 도는 비대화 실행은 그 세션의 본 AI 가 아니다.** 사람 세션의 본 AI 는 사람이 말을 거는
//   대화형 화면(TUI)이다 — 셸 도구가 띄운 실행은 사람과 대화하지 않는다. 비대화는 **긍정 신호가 있을 때만** 참이다:
//   · claude — CLAUDE_CODE_ENTRYPOINT 가 비대화 진입점(sdk-cli · sdk-ts · sdk-py · github-action · mcp)이거나 SESSION_ATTENDED=0
//              (harness-registry 의 claude.headless 와 같은 표 — 2.1.285 실측: 대화형 = cli·1, `claude -p` = sdk-cli·0).
//   · codex  — ① 대화 파일 첫 줄 session_meta 가 정본이다: exec 라고 말하면(originator codex_exec · source exec, 0.154.0 실측) 안쪽,
//                다른 것을 말하면(본 TUI codex-tui · 라이블리 app-server 의 lively) 본 AI 다.
//              ② 대화 파일이 아직 없거나 못 읽을 때(첫 훅) · 대화 파일을 모를 때(MCP 프록시) — **위로 올라가 처음 만나는 codex 프로세스의
//                하위 명령**을 본다. exec(별칭 e)이면 안쪽이다. codex 는 훅(`env LIVELY_HARNESS=codex node …` — env 가 node 로 바뀐다)과
//                MCP 서버(`lively mcp` — 런처가 node 로 exec 한다)를 **직접** 띄운다(2026-12-12 맥미니 실측: 훅의 부모 = `codex exec …`).
//                처음 만나는 codex 에서 멈추므로 더 바깥의 codex(본 TUI)는 보지 않는다. 리눅스는 /proc(인자 그대로) · 맥은 ps · 그 밖은 모른다.
//                ⚠ 맥 ps 는 인자를 공백으로 이어 붙여 경계를 잃는다 — `codex -c 'k=a exec b'` 와 `codex -c k=a exec b` 가 같아 보인다.
//                 그래서 맥에서는 실행 파일 **바로 다음 인자**가 하위 명령일 때만 믿는다(`codex exec …`). 옵션이 앞에 오면 모른다(본 AI 쪽 —
//                 본 AI 를 침묵시키는 오판보다 안쪽 실행 하나를 놓치는 편이 낫다). 라이블리 런처가 띄우는 본 TUI 는 옵션으로 시작한다
//                 (`codex --no-alt-screen --model … --config k=v --approve-for-me -c tui.theme=… --no-daemon` — 맥미니 실측).
//              ⚠ harness-registry 의 codex.headless 는 «못 읽으면 헤드리스» 다(기록 fork 를 권하지 않으려는 쪽). 여기서 그 기본값을 쓰면
//                대화 파일이 아직 없는 본 Codex 의 보고까지 끊긴다 — 이 판정은 반대로 «대화 파일도 계보도 모르면 본 AI» 로 둔다.
//   · 그 밖의 하네스 — 판별 수단이 없다 → 본 AI 로 본다(종전 그대로).
//  사람 세션이 아니면(위탁·앱·상시 세션은 본 AI 자체가 비대화로 돈다) · 박스 밖이면 판정하지 않는다(종전 그대로).
//  ⓘ 웹 대화창 모드(#2439 — 본 Claude 가 `claude --print --input-format stream-json` 으로 돈다)는 걸리지 않는다: 그 프로세스는 세션
//   컨테이너 exec(매니지드) · 게이트웨이 프로세스(셀프호스트)에서 뜨고 박스 env(LIVELY_SESSION_ID)를 받지 않는다(lvly-cloud
//   sessionbroker buildRunArgs · session-exec-relay 실측) — 그래서 «박스 밖» 으로 판정하지 않는다.
//  ⚠ Claude 는 계보를 보지 않는다 — 프로세스 이름이 버전 번호(2.1.345)라 이름으로 못 가리고, env 신호로 충분하다.
//
// ── 쓰는 곳 ──
//  work-flag(대화 id · 단계 · 마지막 말 보고) · run-custom(조직 훅 env · «이어 간다» 알림) · stop-writeback-gate(«이어 간다» 알림) ·
//   stop-hold(그 알림 자체가 한 번 더 거른다) · MCP 프록시(x-lively-nested).
//  usage-report 는 쓰지 않는다 — 상시 세션의 대화형 Claude 상태줄(statusLine)에만 배선되고(catalog managedStatusLineSpec) 비대화 실행엔
//   상태줄이 없다. 사용량도 세션이 아니라 토큰의 계정으로 묶인다.
import { readFileSync, openSync, readSync, closeSync } from "node:fs";
import { spawnSync as nodeSpawnSync } from "node:child_process";

export const HEADLESS_CLAUDE_ENTRYPOINTS = new Set(["sdk-cli", "sdk-ts", "sdk-py", "claude-code-github-action", "mcp"]);

const isBox = (env) => /^box-[a-z0-9-]+-[a-f0-9]{8}$/.test(String(env?.LIVELY_SESSION_ID ?? "").trim());
const humanSession = (env) => String(env?.LIVELY_SESSION_KIND ?? "").trim().toLowerCase() === "human";

/** 대화 파일 앞 4KB — 첫 줄 session_meta 의 originator·source 는 앞 1KB 안에 있다(0.154.0 실측: 530·580바이트). 못 읽으면 던진다. */
export function readTranscriptHead(p) {
  const fd = openSync(p, "r");
  try {
    const b = Buffer.alloc(4096);
    const n = readSync(fd, b, 0, b.length, 0);
    return b.toString("utf8", 0, n);
  } finally { closeSync(fd); }
}

// ── codex 프로세스 계보(머리말 codex ②) ──

//  codex 의 전역 옵션 중 값을 하나 받는 것 — 하위 명령을 찾을 때 그 값을 건너뛴다(`codex -c k=v exec` · `codex -m gpt-5 e …`).
const CODEX_VALUE_OPTS = new Set(["-c", "--config", "-m", "--model", "-p", "--profile", "-s", "--sandbox", "-a", "--ask-for-approval",
  "-C", "--cd", "-i", "--image", "--enable", "--disable", "--add-dir", "--local-provider"]);

/** 실행 파일 이름이 codex 인가 — codex · codex-<타깃>(npm 이 받는 네이티브 사본) · codex.exe. */
export function isCodexExe(arg0) {
  const exe = String(arg0 ?? "").split(/[\\/]/).pop().toLowerCase();
  return /^codex(?:-[a-z0-9_.-]+)?(?:\.exe)?$/.test(exe);
}

/**
 * 실행 인자 → codex 프로세스면 그 하위 명령(없으면 "" — 대화형 TUI · 모르면 null), codex 가 아니면 null.
 *  인자가 그대로면(리눅스) 첫 번째 옵션 아닌 인자가 하위 명령이다(전역 옵션의 값은 건너뛴다).
 *  joined(맥 ps — 공백으로 이어 붙여 경계를 잃음)면 실행 파일 바로 다음 인자만 본다 — 옵션으로 시작하면 모른다(null, 머리말).
 */
export function codexSubcommand(args, { joined = false } = {}) {
  if (!Array.isArray(args) || !args.length || !isCodexExe(args[0])) return null;
  if (joined) {
    if (args.length === 1) return "";
    const a1 = String(args[1]);
    return a1.startsWith("-") ? null : a1;
  }
  for (let i = 1; i < args.length; i++) {
    const a = String(args[i]);
    if (a === "--") return "";
    if (a.startsWith("-")) { if (CODEX_VALUE_OPTS.has(a)) i++; continue; }
    return a;
  }
  return "";
}

//  외부 명령(/bin/ps)은 HostEffects 계약을 따른다 — 막힌 자리(LIVELY_HOST_EFFECTS=deny)에서는 부르지 않는다(못 읽음 = 본 AI 쪽).
//   시험 샌드박스(LIVELY_HOST_EFFECTS_TEST_MODE=sandbox)에서는 부른다 — ps 는 프로세스 목록을 읽기만 한다(리눅스의 /proc 읽기와 같은 일 ·
//   grok-adapter 가 샌드박스에서 node 를 허용하는 것과 같은 자리). 그래야 시험이 진짜 계보 읽기를 잰다.
function runGated(cmd, args) {
  if (process.env.LIVELY_HOST_EFFECTS === "deny" && process.env.LIVELY_HOST_EFFECTS_TEST_MODE !== "sandbox") return "";
  //  한 번에 0.5초 — 계보는 많아야 세 번 읽으니 훅 하나가 여기서 쓰는 시간은 1.5초를 넘지 않는다(ps 는 보통 수십 ms).
  const r = nodeSpawnSync(cmd, args, { encoding: "utf8", timeout: 500, stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? String(r.stdout || "") : "";
}

/**
 * 그 pid 의 부모 pid 와 실행 인자. 리눅스 /proc(인자 그대로) · 맥 `/bin/ps`(한 번 — joined: 경계를 잃은 인자) · 그 밖(윈도)은 모른다(null).
 */
export function procInfo(pid, { platform = process.platform, readFile = readFileSync, run = runGated } = {}) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  try {
    if (platform === "linux") {
      const args = String(readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0").filter((s) => s !== "");
      const stat = String(readFile(`/proc/${pid}/stat`, "utf8"));
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[1]);
      return args.length && Number.isInteger(ppid) ? { ppid, args } : null;
    }
    if (platform === "darwin") {
      const out = String(run("/bin/ps", ["-ww", "-o", "ppid=,args=", "-p", String(pid)]) || "");
      const m = /^\s*(\d+)\s+(\S.*)$/.exec(out.split("\n")[0] || "");
      return m ? { ppid: Number(m[1]), args: m[2].trim().split(/\s+/), joined: true } : null;
    }
  } catch { /* 못 읽음 */ }
  return null;
}

/**
 * 위로 올라가 처음 만나는 codex 프로세스의 하위 명령("" = 대화형 TUI). codex 조상이 없거나(maxDepth 안) 못 읽거나
 *  그 codex 의 하위 명령을 모르면 null. **처음 만나는 codex 에서 멈춘다** — 하위 명령을 몰라도 더 바깥 codex 로 넘어가지 않는다.
 */
export function codexAncestorSubcommand({ pid = process.ppid, info = procInfo, maxDepth = 3 } = {}) {
  let p = pid;
  for (let d = 0; d < maxDepth && Number.isInteger(p) && p > 1; d++) {
    const i = info(p);
    if (!i) return null;
    if (isCodexExe(i.args?.[0])) return codexSubcommand(i.args, { joined: !!i.joined });
    if (i.ppid === p) return null;
    p = i.ppid;
  }
  return null;
}

//  이 프로세스의 계보는 바뀌지 않는다 — 한 번만 잰다(MCP 프록시는 요청마다 묻는다).
let ancestorMemo;
const defaultCodexAncestor = () => (ancestorMemo === undefined ? (ancestorMemo = codexAncestorSubcommand()) : ancestorMemo);

/**
 * 비대화 실행이라는 **긍정 신호**가 있나(머리말). readHead(path) 는 대화 파일 앞부분을 돌려준다(못 읽으면 던지거나 빈 값).
 *  codexAncestor() 는 처음 만나는 codex 조상의 하위 명령(codexAncestorSubcommand 의 답)이다 — 시험이 갈아 끼운다.
 */
export function positivelyHeadless(harnessId, payload, env, readHead = readTranscriptHead, codexAncestor = defaultCodexAncestor) {
  const id = String(harnessId || "").trim().toLowerCase();
  if (id === "claude") {
    return HEADLESS_CLAUDE_ENTRYPOINTS.has(String(env?.CLAUDE_CODE_ENTRYPOINT ?? "").trim()) || String(env?.CLAUDE_CODE_SESSION_ATTENDED ?? "") === "0";
  }
  if (id === "codex") {
    const t = typeof payload?.transcript_path === "string" ? payload.transcript_path : "";
    if (t && typeof readHead === "function") {
      let head = "";
      try { head = String(readHead(t) || ""); } catch { head = ""; }
      if (/"type"\s*:\s*"session_meta"/.test(head)) return /"originator"\s*:\s*"codex_exec"/.test(head) || /"source"\s*:\s*"exec"/.test(head);
    }
    //  ② 대화 파일이 아직 없다(첫 훅) · 대화 파일을 모른다(MCP 프록시) — 부모 codex 의 하위 명령을 본다(머리말).
    let sub = null;
    try { sub = typeof codexAncestor === "function" ? codexAncestor() : null; } catch { sub = null; }
    return sub === "exec" || sub === "e";
  }
  return false;
}

/** 사람 세션 안에서 띄운 안쪽 실행인가 — 그러면 박스 이름으로 보고·이름 짓기·태스크 처리를 하지 않는다(머리말). */
export function nestedRun({ harnessId, payload = null, env = process.env, readHead = readTranscriptHead, codexAncestor = defaultCodexAncestor } = {}) {
  if (!isBox(env) || !humanSession(env)) return false;
  return positivelyHeadless(harnessId, payload, env, readHead, codexAncestor);
}

/** 조직 훅에 넘길 env — 안쪽 실행이면 세션 종류를 `nested` 로 바꿔 «사람의 작업 세션» 판정(isWorkSessionEnv)이 비켜서게 한다. */
export function orgHookEnv(env, nested) {
  return nested ? { ...env, LIVELY_SESSION_KIND: "nested", LIVELY_RUN_NESTED: "1" } : env;
}
