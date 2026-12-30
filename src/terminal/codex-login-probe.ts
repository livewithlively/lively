// ChatGPT 로그인이 실제로 살아 있나 — 코덱스에 물어서 안다 (#6999).
//
//  ── 왜 ──
//  우리 «로그인됨» 은 자격 파일이 있나만 본다. OpenAI 가 거둔 로그인도 파일은 그대로 남아 «로그인됨» 이고, 코덱스는 그 로그인으로 시작하면
//  몇 초 만에 종료 코드 1 로 끝난다. 그때 남기는 글도 로그인 이야기가 아니다(«Failed to load cloud config bundle») — 네트워크가 막혀도 같은 글이 나온다.
//  그래서 사람은 무엇을 해야 하는지 알 수 없었다(2026-12-28 상민님). 파일도 화면 글도 답이 아니라서 코덱스에 계정을 물어 401 이 오는지 본다.
//
//  ── 잰 것(2026-12-29 · codex 0.180.0 · 서명이 틀린 토큰으로 401 을 받게 했다) ──
//                         account/read                                              account/rateLimits/read
//   정상                  account 가 온다                                           값이 온다
//   파일 없음             account: null                                             «codex account authentication required …»
//   거둬짐 · 갱신 토큰 X  «… request failed (HTTP 401)» · «… unauthorized (401)»    «… failed: 401 Unauthorized …»
//   거둬짐 · 갱신 토큰 O  «… (HTTP 401)» · «… Please log out and sign in again.»    위와 같거나 «… sign in again.»
//   네트워크 막힘         «… request failed» · «… discovery failed» (401 이 없다)   «error sending request …»
//  둘 다 묻는 이유: 앞 판의 코덱스는 account/read 를 서버에 묻지 않고 파일로만 답한다.
//
//  모델은 부르지 않는다. 답의 글은 그 사람의 자리를 떠나지 않고 상태 한 낱말만 나온다.
import { loginShQuote } from "./ai-login-run.js";

/** alive = 쓸 수 있다 · dead = 거둬졌거나 끝났다 · none = 로그인한 적이 없다 · unknown = 묻지 못했다(네트워크 · 도구 없음 · 시간 초과). */
export type AiLoginAlive = "alive" | "dead" | "none" | "unknown";
const STATES: readonly AiLoginAlive[] = ["alive", "dead", "none", "unknown"];

/** 회사 요금제는 401 을 받고도 다섯 번 다시 해 본 뒤 답한다(10.6초 실측). 갱신까지 겹쳐도 넉넉한 값이다. */
export const PROBE_TIMEOUT_MS = 40_000;
const MARK = "@@login";

/** 물은 답 하나 — 오류 글이거나 결과다. null 은 답이 없다. */
interface Reply { error?: { message?: unknown } | null; result?: unknown }

/**
 * (순수) 코덱스의 두 답 → 로그인 상태.
 *  401 이나 «다시 로그인하라» 가 있을 때만 dead 다. 까닭을 모르는 실패는 unknown — 멀쩡한 로그인을 다시 하라고 하지 않는다.
 *  ⚠ 그 사람의 자리에서 도는 스크립트에도 이 함수를 글자 그대로 싣는다(판정이 두 벌이 되지 않게). 그래서 바깥 이름을 쓰지 않고, 안에 이름 붙은 함수도 두지
 *   않는다 — esbuild(keepNames)가 거기에 `__name(…)` 을 끼워 넣어 떼어 간 자리에서 죽는다(시험 P5 가 그 도구로 돈다).
 */
export function codexLoginVerdict(account: Reply | null, limits: Reply | null): AiLoginAlive {
  if ([account, limits].some((r) => /\b401\b|sign(?:ing)? in again|log out and/i.test(String(r?.error?.message ?? "")))) return "dead";
  const got = account?.result as { account?: { type?: unknown } | null; requiresOpenaiAuth?: unknown } | undefined;
  if (got && got.account === null) return got.requiresOpenaiAuth === false ? "unknown" : "none";
  //  API 키로 쓰는 사람은 사용량을 물을 수 없다 — 계정이 온 것으로 충분하다.
  if (got?.account && (limits?.result || got.account.type === "apiKey")) return "alive";
  return "unknown";
}

/** 코덱스에 두 가지를 묻고 상태 한 낱말을 찍는다. 자격 파일은 코덱스만 읽는다. */
const ASK_JS = String.raw`
const { spawn } = require("node:child_process");
const verdict = ${codexLoginVerdict.toString()};
const [home, ms] = [process.argv[1], Number(process.argv[2])];
const say = (s) => { process.stdout.write("${MARK} " + s + "\n"); };
const child = spawn("codex", ["app-server"], { cwd: home, detached: true, stdio: ["pipe", "pipe", "ignore"],
  env: { HOME: home, CODEX_HOME: home + "/.codex", PATH: process.env.PATH, LANG: process.env.LANG, LIVELY_OFF: "1", LIVELY_HOOKS_OFF: "1" } });
let done = false, buf = "", got = [];
const end = (s) => {
  if (done) return;
  done = true; say(s);
  try { process.kill(-child.pid, "SIGTERM"); } catch { /* 이미 끝났다 */ }
  setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } process.exit(0); }, 500);
};
setTimeout(() => end(verdict(got[2] ?? null, got[3] ?? null)), ms);
child.on("error", () => end("unknown"));
child.stdin.on("error", () => {});
child.on("close", () => end(verdict(got[2] ?? null, got[3] ?? null)));
const send = (m) => { try { child.stdin.write(JSON.stringify(m) + "\n"); } catch { /* 닫혔다 */ } };
send({ method: "initialize", id: 1, params: { clientInfo: { name: "lively", title: "Lively", version: "1" } } });
child.stdout.setEncoding("utf8");
child.stdout.on("data", (d) => {
  buf += d;
  for (let i; !done && (i = buf.indexOf("\n")) >= 0;) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (!m || m.method || typeof m.id !== "number") continue;
    got[m.id] = m;
    if (m.id === 1) { send({ method: "initialized" }); send({ method: "account/read", id: 2, params: { refreshToken: false } }); }
    else if (m.id === 2) { const v = verdict(m, null); if (v === "dead" || v === "none") end(v); else send({ method: "account/rateLimits/read", id: 3 }); }
    else if (m.id === 3) end(verdict(got[2], m));
  }
});
`;

/**
 * 그 사람의 자리에서 돌릴 셸. 세션에 주입된 인증 환경변수는 물려주지 않는다.
 *  401 을 받으면 코덱스가 갱신 토큰을 쓸 수 있어, 우리 쪽 갱신(direct-collect-login REFRESH_CODEX_JS)과 같은 잠금을 잡는다. 못 잡아도 묻는다 — 코덱스끼리는 원래 겹쳐 돈다.
 */
export function codexLoginProbeScript(home: string, timeoutMs = PROBE_TIMEOUT_MS): string {
  return [
    `export HOME=${loginShQuote(home)}`,
    `command -v node >/dev/null 2>&1 && command -v codex >/dev/null 2>&1 || { echo '${MARK} unknown'; exit 0; }`,
    `umask 077; { exec 9>>"$HOME/.lively-direct-codex-refresh.lock" && command -v flock >/dev/null 2>&1 && flock -x -w 5 9; } 2>/dev/null || true`,
    `env -i HOME="$HOME" PATH="$PATH" node -e ${loginShQuote(ASK_JS)} "$HOME" ${Math.max(1_000, Math.floor(timeoutMs))} 2>/dev/null || echo '${MARK} unknown'`,
  ].join("\n");
}

/** (순수) 셸의 출력 → 상태. 모르는 글이면 unknown. */
export function readCodexLoginProbe(out: unknown): AiLoginAlive {
  const m = typeof out === "string" ? new RegExp(`^${MARK} (\\w+)\\s*$`, "m").exec(out) : null;
  return STATES.find((s) => s === m?.[1]) ?? "unknown";
}
