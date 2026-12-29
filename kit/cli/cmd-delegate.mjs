// ═══════════════════════════════════════════════════════════════════════════
// `lively delegate` 서브커맨드 (#869 §11) — lively.mjs 에서 **원문 그대로** 분리한 조각(#1313 R52).
//  cmd-node.mjs 와 같은 레일: lively.mjs 가 dynamic import 로 부르고 공용 원시함수를 ctx 로 주입한다
//  (부트스트랩이 lively.mjs 한 파일만 내려받으므로 static import 는 못 쓴다 — 사연은 cmd-node.mjs 머리말).
//
//  주입 컨텍스트  ctx = { say, dim, green, red, die, api, sleep }
// ═══════════════════════════════════════════════════════════════════════════

// ctx 주입 슬롯 — 아래 함수 본문은 lively.mjs 원문 그대로다(이름·들여쓰기 무변경).
let say, dim, green, red, die, api, sleep;

export function delegateCommands(ctx) {
  ({ say, dim, green, red, die, api, sleep } = ctx);
  return { cmdDelegate };
}

/** `lively delegate` 사용법 — `--help`·`-h`·`help` 와 인자 오류 때 **위탁 대신** 이것을 보여준다(#5028). */
export function delegateUsage() {
  return [
    "사용법: lively delegate \"<작업 지시>\" [옵션]     무거운 작업을 워커 노드/중앙에 위탁 — 진행을 미러하고 결과 출력 후 종료",
    "        lively delegate status|logs|cancel <번호>",
    "        lively delegate list",
    "",
    "⚠ 작업 지시를 주면 **실제 위탁이 생성**됩니다. 이 도움말은 --help · -h · help 로 보며, 그때는 아무것도 위탁하지 않습니다.",
    "",
    "위탁 옵션",
    "  --repo <이름>        대상 레포를 워커에 자동 준비(공유 base → worktree, 그 자리가 cwd)",
    "  --ref <ref>          --repo 를 뜰 ref",
    "  --node <id>          이 노드에 배치",
    "  --ram <MB>  --cpu <N>  --disk <MB>   필요 자원(이만큼 여유 있는 노드에만 배치)",
    "  --docker             docker 가 되는 노드에만 배치",
    "  --timeout <초>       제한 시간",
    "  --json               끝나면 위탁 레코드를 JSON 한 줄로 stdout 에(진행 미러 끔)",
    "  --detach             번호만 출력하고 즉시 종료 — 결과는 lively delegate logs <번호> 로 받는다",
    "  --                   이후 인자는 전부 작업 지시로 — 옵션처럼 생긴 낱말(--watch 등)을 지시에 넣을 때",
    "",
    "하위 명령",
    "  status <번호>        위탁 레코드(JSON)",
    "  logs <번호>          진행 미러 — 끝나면 결과 출력 후 종료 (--json)",
    "  cancel <번호>        취소",
    "  list                 최근 위탁 목록(상태 · 컴퓨터 · 맡은 에이전트)",
    "",
    "이 세션에 붙인 에이전트가 맡아 일하고, 없으면 기본 에이전트가 맡습니다. 돌던 AI 계정의 한도가 차거나 로그인이 풀리면 같은 컴퓨터에서 다음 AI 계정으로 이어서 합니다.",
    "",
    "예",
    "  lively delegate \"npm test 전체 실행하고 실패만 보고\" --repo lively --ram 4096 --timeout 1800",
    "  lively delegate logs 42",
    "",
    "진행은 stderr, 최종 결과는 stdout · 종료 코드 0=성공 · 1=실패 · 2=사용법 오류/가용 노드 없음",
  ].join("\n");
}

const isHelpFlag = (a) => a === "--help" || a === "-h";
// 옵션 모양 — 빈칸 없는 `-x`/`--xyz`. 따옴표로 묶은 지시("-x 로 실행해")·음수("-1")는 해당 없음.
//  `--ram=2048` 처럼 `=` 로 값을 붙인 꼴도 옵션이다(GNU 관례) — 안 그러면 지시에 붙어 자원 조건 없이 위탁된다.
const looksLikeOption = (a) => /^--?[A-Za-z][\w-]*(=|$)/.test(a);
const SUBCOMMANDS = ["status", "cancel", "logs", "list"];

/**
 * `lively delegate` 인자 해석(순수 — 테스트 seam, #5028).
 *
 * ★ 왜 떼어냈나: 종전 해석은 모르는 낱말을 **전부 작업 지시에 붙였다**. 그래서 `lively delegate --help` 가
 *  도움말이 아니라 «--help» 라는 지시의 **실제 위탁**을 만들었고, 노드 배치를 기다리며 끝나지 않았다 —
 *  AI 세션들이 사용법을 보려다 이걸 반복해서 밟았다. `lively node --help`(#4006)와 같은 계열의 사고라 같은
 *  원칙으로 뒤집는다: «모르면 실행한다» → «모르면 멈추고 사용법을 보여준다».
 *   · `--help`/`-h`(`--` 앞 어디든) 또는 첫 낱말 `help` → 도움말. 하위 명령 뒤에 와도(`logs 3 --help`) 마찬가지.
 *   · 모르는 옵션(`--halp`·`--detatch`) → 오류. 지시에 넣으려면 `--` 뒤에 둔다.
 *   · 값이 필요한 옵션에 값이 없거나 숫자 옵션이 숫자가 아니면 → 오류(종전엔 NaN·undefined 로 조용히 위탁됐다).
 *
 * @param {string[]} rest `lively delegate` 뒤의 인자 원형
 * @returns {{action:"help"|"status"|"cancel"|"list"|"logs"|"run", id:string|null, prompt:string, need:object,
 *            detach:boolean, json:boolean, error:string|null}}
 */
export function parseDelegateArgv(rest = []) {
  // `--json-events` 는 main() 이 이미 소비한 전역 계약이다(cmd-node 의 parseNodeArgv 와 같은 이유로 없는 셈 친다).
  const args = (Array.isArray(rest) ? rest : []).map((a) => String(a)).filter((a) => a !== "--json-events");
  const out = { action: "run", id: null, prompt: "", need: {}, detach: false, json: false, error: null };
  const dd = args.indexOf("--");
  const head = dd < 0 ? args : args.slice(0, dd);
  if (head.some(isHelpFlag) || args[0] === "help") return { ...out, action: "help" };
  const sub = args[0];
  if (["status", "cancel", "logs"].includes(sub)) {
    const id = args[1];
    if (!/^\d+$/.test(id || "")) return { ...out, action: sub, error: `위탁 번호가 필요합니다. 예: lively delegate ${sub} 3` };
    return { ...out, action: sub, id, json: args.includes("--json") };
  }
  if (sub === "list") return { ...out, action: "list" };
  //  프로토타입 없는 표 — `constructor`·`toString` 같은 낱말이 들어간 지시가 Object.prototype 을 옵션으로 읽혀
  //   «양수가 필요합니다» 로 거절되지 않게 한다(자기 키만 옵션이다).
  const NUM = { __proto__: null, "--ram": "need_ram_mb", "--cpu": "need_cpu", "--disk": "need_disk_mb", "--timeout": "timeout_sec" };
  const STR = { __proto__: null, "--node": "node", "--repo": "repo", "--ref": "ref" };
  const parts = [];
  for (let i = 0; i < args.length; i++) {
    let t = args[i];
    if (t === "--") { parts.push(...args.slice(i + 1)); break; }
    // `--ram=2048` → `--ram 2048` 로 펼친다(값을 붙인 꼴). 모르는 옵션이면 아래에서 그대로 거부된다.
    let inline;
    const eq = /^(--[A-Za-z][\w-]*)=(.*)$/.exec(t);
    if (eq && (NUM[eq[1]] || STR[eq[1]])) { t = eq[1]; inline = eq[2]; }
    if (NUM[t] || STR[t]) {
      const v = inline !== undefined ? inline : args[i + 1];
      if (v === undefined || v === "" || (inline === undefined && looksLikeOption(v))) return { ...out, error: `\`${t}\` 에는 값이 필요합니다` };
      if (NUM[t]) {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) return { ...out, error: `\`${t}\` 에는 양수가 필요합니다 (받은 값: ${v})` };
        out.need[NUM[t]] = n;
      } else out.need[STR[t]] = v;
      if (inline === undefined) i++;
      continue;
    }
    if (t === "--docker") { out.need.needs_docker = true; continue; }
    if (t === "--detach") { out.detach = true; continue; }
    if (t === "--json") { out.json = true; continue; }
    if (looksLikeOption(t)) return { ...out, error: `알 수 없는 옵션: ${t} — 작업 지시에 넣으려면 \`--\` 뒤에 두세요` };
    parts.push(t);
  }
  out.prompt = parts.join(" ").trim();
  if (!out.prompt) return { ...out, error: "위탁할 작업 지시가 필요합니다." };
  // 하위 명령은 맨 앞에서만 읽는다 — `delegate --json logs 3` 이 «logs 3» 이라는 지시의 위탁이 되지 않게 멈춘다.
  //  그런 문장을 정말 위탁하려면 지시를 따옴표로 묶는다(낱말 하나가 아니게 되어 여기 걸리지 않는다).
  if (SUBCOMMANDS.includes(parts[0])) {
    return { ...out, error: `하위 명령 ${parts[0]} 은 맨 앞에 둡니다 — 예: lively delegate ${parts[0]}${parts[0] === "list" ? "" : " <번호>"}` };
  }
  return out;
}

// ── 위탁(delegate, #869 §11) — 세션이 무거운 1회성 작업을 워커/중앙에 위탁하는 클라이언트 프로세스. ──
//  하네스의 Bash/백그라운드셸/서브에이전트와 동형: 실행→진행 stdout 미러→결과 출력+exit code(0/1).
//  진행 로그는 게이트웨이가 워커 stream.jsonl 을 오프셋 tail 로 릴레이(폴링). 진행은 stderr, 최종 결과는 stdout.
// stream.jsonl 청크를 소비 — 항상 파싱해 최종 result 이벤트를 잡고(스케줄러 타이밍 무관 = 클라 자립),
//  mirror 면 assistant 텍스트/툴사용을 stderr 로 흘린다(진행은 stderr, 최종 결과는 stdout — 분리).
let _cbuf = "", _finalResult = null, _finalIsError = false;
function consumeStream(chunk, mirror) {
  _cbuf += chunk;
  const lines = _cbuf.split("\n"); _cbuf = lines.pop();
  for (const ln of lines) {
    if (!ln.trim()) continue;
    let ev; try { ev = JSON.parse(ln); } catch { continue; }
    if (ev.type === "result") { _finalResult = typeof ev.result === "string" ? ev.result : JSON.stringify(ev); if (ev.is_error) _finalIsError = true; }
    else if (mirror && ev.type === "assistant" && ev.message && Array.isArray(ev.message.content)) {
      for (const b of ev.message.content) {
        if (b.type === "text" && b.text) process.stderr.write(dim(b.text) + "\n");
        else if (b.type === "tool_use") process.stderr.write(dim(`· ${b.name}`) + "\n");
      }
    }
  }
}
// ── 기다리기 (#6174) ─────────────────────────────────────────────────────────────────────────────
//  종전 루프는 «done 이 올 때까지» 만 알았다. 그래서 아래 셋에서 **영영 안 끝났다**(2026-12-13 운영: 백그라운드로 건 이 명령이 20일째 살아
//  그 세션 컨테이너를 붙잡았다 — 세 건 모두 ① 이었다):
//   ① 배치 전에 실패·취소된 위탁 — 서버가 `status:"failed"` 를 주면서 `done:false` 였다(서버도 고쳤지만, 옛 서버에 붙은 CLI 도 끝나야 한다).
//   ② 다시 물어도 소용없는 오류 — 그 위탁이 없다(404) · 접속 열쇠가 죽었다(401·403).
//   ③ 게이트웨이에 닿지 않는 채로 한없이 — 위탁은 서버에서 따로 돌고(제한 시간도 서버가 건다) 이 명령은 미러일 뿐이다.
const TERMINAL_STATUSES = ["done", "failed", "canceled"];
/** 게이트웨이에 연달아 이만큼 못 닿으면 기다리기를 그만둔다(위탁 자체는 서버에서 계속 돈다). env LIVELY_DELEGATE_OFFLINE_MAX_SEC. */
export const DELEGATE_OFFLINE_MAX_MS = 30 * 60_000;
/**
 * 소용없는 오류(②)를 연달아 이만큼 맞아야 그만둔다. 게이트웨이를 갈아 끼우는 순간의 라우터·프록시도 404·403 을 낼 수 있고, 그건 응답만으로는
 *  «그 위탁이 없다» 와 구분되지 않는다 — 한 번은 다시 묻는다(2초 뒤). 진짜로 없는 위탁 · 죽은 열쇠는 다음 물음에도 같은 답이다.
 */
export const DELEGATE_GONE_STREAK = 2;
/** (순수) 다시 물어도 소용없는 오류인가. */
export function isTerminalDelegateError(e) {
  const s = Number(e && e.status);
  return s === 401 || s === 403 || s === 404;
}
/** (순수) 이 로그 응답이 «끝났다» 인가 — done 이거나, 상태가 종결인데 더 읽을 조각이 없다(① — 옛 서버의 응답). */
export function logsReplyDone(r) {
  if (!r) return false;
  return !!r.done || (TERMINAL_STATUSES.includes(r.status) && !r.chunk);
}
/**
 * (순수) 다시 배치됐나(#6174) — 응답의 attempt(몇 번째 시도)가 지금까지 따라 읽던 시도와 다르고, 그 시도에서 이미 읽은 바이트가 있다.
 *  시도마다 로그 파일이 새로 시작되는데 from 은 앞 시도에서 센 값이라, 그대로 물으면 새 로그의 앞 from 바이트를 건너뛴다(새 로그가 그보다
 *  짧으면 한 줄도 못 받는다). 그때는 그 응답의 조각을 버리고 0 부터 다시 받는다. attempt 를 안 싣는 옛 서버(seen·now 가 수가 아님)에선 늘 false.
 */
export function attemptMoved(seen, now, from) {
  return Number.isFinite(seen) && Number.isFinite(now) && seen !== now && from > 0;
}
/** (순수) 못 닿는 시간 상한(ms) — env 값이 양수 초면 그 값, 아니면 기본. */
export function offlineMaxMs(env = process.env) {
  const n = Number(env.LIVELY_DELEGATE_OFFLINE_MAX_SEC);
  return Number.isFinite(n) && n > 0 ? n * 1000 : DELEGATE_OFFLINE_MAX_MS;
}
/**
 * 위탁이 끝날 때까지 로그를 따라간다(시험 seam — api·sleep·now·알림을 주입).
 *  @returns { exit, gaveUp } — gaveUp 이 있으면 끝을 못 본 채 그만둔 것이다("gone" = ② · "offline" = ③).
 */
export async function followDelegateLogs(id, io) {
  const maxMs = io.offlineMaxMs ?? offlineMaxMs();
  let from = 0, last = "", failingSince = 0, goneStreak = 0, attempt = NaN;
  let ended = null;   // «끝났다» 는 답을 이미 받았다 — 남은 조각을 마저 받는 중(아래). 그 뒤의 물음이 실패해도 이 끝으로 끝난다.
  for (;;) {
    let r;
    try {
      r = await io.api(`/api/ui/delegate/${id}/logs?from=${from}`, { timeoutMs: 20000 });
      //  200 인데 모양이 아니면(빈 본문 · 프록시의 엉뚱한 답) 일시 오류로 다룬다 — 아래에서 다시 묻는다.
      if (!r || typeof r !== "object") throw new Error("로그 응답의 모양이 다릅니다");
    }
    catch (e) {
      if (ended) return ended;   // 끝은 이미 봤다 — 남은 조각을 못 받았다고 끝난 위탁을 실패나 «못 닿음» 으로 바꾸지 않는다
      if (isTerminalDelegateError(e)) {
        if (++goneStreak >= DELEGATE_GONE_STREAK) return { exit: null, gaveUp: "gone", error: e };
        await io.sleep(2000); continue;
      }
      goneStreak = 0;
      const now = io.now();
      if (!failingSince) failingSince = now;
      if (now - failingSince >= maxMs) return { exit: null, gaveUp: "offline", error: e };
      io.note(`(재연결: ${e.message})`); await io.sleep(2000); continue;
    }
    failingSince = 0; goneStreak = 0;
    //  다시 배치(#6174) — 앞 시도의 오프셋으로 읽은 이 응답의 조각은 새 로그의 중간부터라 버리고, 0 부터 곧바로 다시 묻는다.
    const at = typeof r.attempt === "number" ? r.attempt : NaN;
    const moved = attemptMoved(attempt, at, from);
    if (Number.isFinite(at)) attempt = at;
    //   앞 시도에서 본 «끝» 도 버린다 — 서버가 그 시도를 다시 돌리고 있다(노드를 잃어 결과를 못 거뒀다). 새 시도의 끝을 따른다.
    if (moved) { from = 0; ended = null; io.restart?.(at); io.note(`다시 배치됐습니다(${at}번째 시도) — 로그를 처음부터 다시 받습니다`); continue; }
    //  끝은 이미 봤다 — 남은 조각을 받는 중에만 더 묻는다. 조각 없는 답이면(끝 표시가 빠진 답이어도 — 그새 노드가 끊겨 서버가 «모름» 을
    //   돌려줄 수 있다) 본 끝으로 끝낸다. 종전엔 첫 «끝» 에서 곧바로 끝냈다 — 그 결과를 뒤집지 않는다.
    if (ended && !r.chunk) return ended;
    if (r.pending) { if (last !== "queued") { io.note("적합한 노드를 기다리는 중…"); last = "queued"; } await io.sleep(2000); continue; }
    if (r.status === "running" && last !== "running") { io.note("워커에서 실행 중…"); last = "running"; }
    const before = from;
    if (r.chunk) { from = r.next; io.chunk(r.chunk); }
    if (logsReplyDone(r)) {
      //  끝났어도 방금 조각을 받았으면 한 번 더 묻는다(#6174) — 조각은 한 번에 256KB 까지라, 뒤늦게 붙었거나 0 부터 다시 받는 중이면
      //   남은 꼬리(결과 줄)가 더 있다. 조각이 비었거나 읽은 자리가 나아가지 않았으면 다 읽은 것이다.
      const end = { exit: r.exit ?? null };
      if (!r.chunk || !(from > before)) return end;
      ended = end;
    }
    if (!r.chunk) await io.sleep(1000);
  }
}
/** (순수) 실패로 끝난 위탁의 마지막 한 줄. 배치되지 않은 위탁엔 볼 워커 세션이 없다 — 그 안내를 붙이지 않는다(#6174). */
export function delegateFailureLine({ id, status, placed, error, exitCode }) {
  if (status === "canceled") return `위탁 #${id} 은 취소됐습니다`;
  return `위탁 실패${error ? ": " + error : exitCode != null ? ` (exit ${exitCode})` : ""}${placed ? " — 워커 세션은 보존됨(웹터미널로 검시)" : ""}`;
}
async function streamAndExit(id, jsonMode) {
  const w = await followDelegateLogs(id, {
    api, sleep, now: () => Date.now(), note: (m) => say(dim(m)), chunk: (c) => consumeStream(c, !jsonMode),
    //  다시 배치되면 앞 시도에서 읽다 만 줄 · 뽑아 둔 결과를 버린다 — 결과는 마지막 시도의 것이어야 한다.
    restart: () => { _cbuf = ""; _finalResult = null; _finalIsError = false; },
  });
  if (w.gaveUp === "gone") die(`위탁 #${id} 을 더 따라갈 수 없습니다 — ${w.error.message}`, 1);
  if (w.gaveUp === "offline") {
    const maxSec = Math.round(offlineMaxMs() / 1000);
    die(`게이트웨이에 ${maxSec >= 60 ? Math.round(maxSec / 60) + "분" : maxSec + "초"} 넘게 닿지 않아 기다리기를 그만둡니다 — ${w.error.message}\n위탁 #${id} 은 서버에서 따로 돕니다. 연결이 돌아오면 \`lively delegate logs ${id}\` 로 결과를 받으세요.`, 1);
  }
  const exitCode = w.exit;
  // 결과 텍스트는 스트림에서 직접 뽑은 게 우선(스케줄러 종결 마킹을 기다리지 않는다). 없으면 status 폴백.
  let result = _finalResult, error = null, status = "", placed = true;
  if (result === null) {
    for (let i = 0; i < 15; i++) {
      //  끝난 뒤의 레코드 조회가 한 번 삐끗했다고 죽지 않는다 — 남은 횟수 안에서 다시 묻는다(못 읽으면 종전처럼 사유 없이 실패로 끝난다).
      const task = await api(`/api/ui/delegate/${id}`).then((x) => x && x.task, () => null);
      if (task && ["done", "failed", "canceled"].includes(task.status)) { result = (task.result && task.result.summary) || ""; error = task.error; status = task.status; placed = !!task.node_id; break; }
      await sleep(1000);
    }
  }
  const ok = exitCode === 0 && !_finalIsError && !error;
  if (jsonMode) { const { task } = await api(`/api/ui/delegate/${id}`); process.stdout.write(JSON.stringify(task) + "\n"); }
  else {
    if (result) process.stdout.write(result + (result.endsWith("\n") ? "" : "\n"));
    if (ok) say(green(`✓ 위탁 #${id} 완료`));
    else say(red(delegateFailureLine({ id, status, placed, error, exitCode })));
  }
  process.exit(ok ? 0 : 1);
}

async function cmdDelegate(rest) {
  // 인자 해석은 순수함수 한 벌이 진다(#5028) — 도움말·오류는 API 를 한 번도 부르지 않고 끝난다.
  const p = parseDelegateArgv(rest);
  if (p.action === "help") { say(delegateUsage()); return; }
  if (p.error) die(`${p.error}\n\n${delegateUsage()}`, 2);
  if (p.action === "status") { const { task } = await api(`/api/ui/delegate/${p.id}`); process.stdout.write(JSON.stringify(task, null, 2) + "\n"); return; }
  if (p.action === "cancel") { await api(`/api/ui/delegate/${p.id}/cancel`, { method: "POST", body: {} }); say(green(`위탁 #${p.id} 취소됨`)); return; }
  if (p.action === "list") { const { tasks } = await api("/api/ui/delegate"); for (const t of (tasks || [])) say(`#${t.id}  ${t.status}${t.node_id ? "  @" + t.node_id : ""}${t.agent ? "  " + t.agent.name : ""}  ${dim((t.prompt || "").slice(0, 60).replace(/\s+/g, " "))}`); return; }
  if (p.action === "logs") { await streamAndExit(p.id, p.json); return; }
  // 기본: 위탁 실행.
  const { prompt, need, detach, json: jsonMode } = p;
  // CLI 는 자체 로그 스트리밍(streamAndExit)을 하므로 서버 wait 는 끈다(이중 대기 방지).
  //  queue 옵션은 CLI 에선 기본 대기(배치 불가면 계속 폴링) — 서버엔 queue:true 로 등록(no_capacity 즉실패 대신).
  const res = await api("/api/ui/delegate", { method: "POST", body: { prompt, ...need, wait: false, queue: true }, fromSession: true });   // #4551 — 시킨 세션을 남긴다
  if (res.no_capacity) { say(red(`위탁 불가 — ${res.reason || "가용 노드 없음"}`)); say(dim("로컬에서 직접 실행하세요.")); process.exit(2); }
  const task = res.task;
  if (detach) { say(green(`위탁 #${task.id} 생성 — 진행: lively delegate logs ${task.id}`)); process.stdout.write(String(task.id) + "\n"); return; }
  say(dim(`위탁 #${task.id} 생성 — 배치 대기…`));
  await streamAndExit(task.id, jsonMode);
}
