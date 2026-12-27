// ───────────────────────────────────────────────────────────────────────────
// org_hook 소스 (event=Stop, harness=all) — 가져오기 연결 도우미가 칸을 열어 둔 채 턴을 끝내지 않게 한다(상민 2026-12-17).
//  ⚠ 키트 번들 파일 아님. run-custom.mjs 가 게이트웨이에서 받아 임시 .mjs(ESM)로 실행한다.
//
//  왜: 가져오기 창은 고른 앱을 한 칸씩 연결 도우미에게 맡긴다. 도우미가
//   ① 사람이 «여기서 멈출게요» 를 고른 뒤 말로만 «멈췄어요» 하고 턴을 끝내자, 창은 그 칸(PostgreSQL)을 «확인이 필요해요» 로 둔 채
//      뒤에 남은 MySQL · Cloud SQL · RDS 로 넘어가지 못했다 — 사람에게는 «도우미가 끝나 버렸다» 로 보였다.
//   ② MySQL 접속 정보를 대화 글로만 묻고 턴을 끝내자, 사람에게는 답할 칸이 없었다 — 사람은 가져오기 창만 보고 대화는 숨겨져 있다.
//   스킬 글(공통 규칙 «가져오기가 맡긴 연결의 끝»)로만 두면 또 빠진다 — 그래서 턴 끝에 기계가 본다.
//
//  하는 일(Stop 판): 이 세션이 가져오기 도우미 자리(작업 폴더가 <개인 루트>/liv — 서버가 도우미를 거기 연다)면 게이트웨이에
//   «이 턴을 이대로 끝내도 되나» 를 묻는다(GET /api/ui/me/connect/turn?session_id=<이 세션>). 판정은 서버가 한다(src/sessions/connect-step.ts):
//   창이 맡긴 칸이 열려 있는데 그 칸의 끝(session_connect_step) · 열린 요청 카드(session_ask_*) · 로그인 넘김 대기가 모두 없으면 hold.
//   hold 면 서버가 준 말 그대로 한 번 막는다(decision:block) — 도우미가 카드로 묻거나 칸을 끝내고 다시 턴을 끝낸다.
//
//  불변식:
//   · **한 턴에 한 번만** 막는다 — 하네스가 이미 Stop 훅으로 이어 가게 한 턴(stop_hook_active)이면 보지 않는다(러너도 한 번 더 거른다).
//   · 도우미 자리가 아니면 망에 나가지 않는다 — 이 훅은 모든 세션의 턴 끝마다 돈다.
//   · 어떤 실패든 무출력 exit 0(모르면 막지 않는다) — 서버를 못 부름 · 시간 초과 · 토큰 없음 · 옛 서버(문이 없다 404).
//   · 토큰은 argv · 출력에 싣지 않는다.
// lively-hook-runtime: worker
// ───────────────────────────────────────────────────────────────────────────
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 도우미가 열리는 작업 폴더 이름(<개인 루트>/liv — src/org/liv/folder.ts LIV_SUBPATH). */
const HELPER_DIR = "liv";
// 그 폴더에서 연 세션이 아니면 러너가 이 훅을 띄우지 않는다(kit/hooks/hook-skip.mjs ①). 아래 판정과 같은 뜻이다(마지막 폴더 이름).
// lively-hook-when: cwd IN_HELPER_DIR
const IN_HELPER_DIR = /(?:^|[\\/])liv[\\/]*$/;
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
/** 서버를 기다리는 상한 — 턴 끝을 오래 붙잡지 않는다(러너의 이벤트 예산 안). */
const FETCH_MS = 2500;

const readStdin = () => new Promise((resolve) => {
  let d = "", done = false; const fin = () => { if (!done) { done = true; resolve(d); } };
  try {
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { d += c; if (d.length > 2_000_000) fin(); });
    process.stdin.on("end", fin); process.stdin.on("error", fin); setTimeout(fin, 600);
  } catch { fin(); }
});

/** 게이트웨이 주소 · 토큰 — 러너가 고른 env 가 먼저, 없으면 ~/.lively 파일(knowledge-recall · liv-session-boot 와 같은 출처). */
function gateway(env = process.env) {
  const home = env.LIVELY_HOME || os.homedir();
  const readLocal = (rel) => { try { return fs.readFileSync(path.join(home, ".lively", rel), "utf8").trim(); } catch { return ""; } };
  const token = String(env.LIVELY_TOKEN || "").trim() || readLocal("token");
  if (!token) return null;
  const base = (String(env.LIVELY_GATEWAY_URL || "").trim() || readLocal("gateway-url") || "http://localhost:8080")
    .replace(/\/?(mcp)?\/*$/i, "").replace(/\/+$/, "");
  return { token, base };
}

async function main() {
  if (process.env.LIVELY_OFF === "1" || process.env.LIVELY_HOOKS_OFF === "1") return;
  let input = {};
  try { input = JSON.parse((await readStdin()) || "{}") || {}; } catch { return; }
  if (String(input.hook_event_name || input.hookEventName || "") !== "Stop") return;
  if (input.stop_hook_active === true || input.stopHookActive === true) return;   // 이미 한 번 이어 갔다
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  if (!IN_HELPER_DIR.test(cwd) || path.basename(cwd) !== HELPER_DIR) return;                                   // 도우미 자리가 아니다 — 망에 나가지 않는다
  const sid = String(process.env.LIVELY_SESSION_ID || "").trim();
  if (!SID_RE.test(sid)) return;                                                    // 라이블리가 띄운 세션이 아니다
  const g = gateway();
  if (!g) return;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_MS);
  let verdict = null;
  try {
    const res = await fetch(`${g.base}/api/ui/me/connect/turn?session_id=${encodeURIComponent(sid)}`, {
      signal: ctl.signal,
      headers: {
        authorization: `Bearer ${g.token}`,
        "x-lively-session": sid,
        ...(String(process.env.LVLY_TENANT_SLUG || "").trim() ? { "x-lively-workspace": String(process.env.LVLY_TENANT_SLUG).trim() } : {}),
      },
    });
    if (res.ok) verdict = await res.json();
  } catch { return; }
  finally { clearTimeout(timer); }
  if (!verdict || verdict.hold !== true || typeof verdict.reason !== "string" || !verdict.reason.trim()) return;
  process.stdout.write(JSON.stringify({ decision: "block", reason: verdict.reason.trim() }) + "\n");
}

main().then(() => process.exit(0)).catch(() => process.exit(0));
