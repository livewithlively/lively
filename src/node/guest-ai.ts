// 고객 기기의 게스트에서 AI 로그인 (#6707).
//  게스트의 세션은 격리 컨테이너 안에서 돌고 하네스 실행 파일도 그 안에만 있다. 그래서 로그인 CLI 는 그 사람 홈이 붙은 컨테이너에서
//  띄운다. 로그인 여부는 그 홈의 자격 파일이 있는지로 본다. 자격의 값은 있는지만 확인하고 어디에도 싣지 않는다.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { aiLoginArgv } from "../terminal/ai-login-flow.js";
import { ensureHarnessSeat, dropLoginSession } from "../terminal/ai-login-run.js";
import { sessionSpawnArgv } from "../terminal/session-exec.js";

/** 게스트 관리 프로세스가 정해 준 구성원. 게스트가 아니면 빈 문자열이다. */
export const guestMember = (env: NodeJS.ProcessEnv = process.env): string => env.LIVELY_GUEST_MEMBER || "";

const FILES: Readonly<Record<string, { file: string; has: (v: Record<string, any>) => boolean }>> = {
  claude: { file: ".claude/.credentials.json", has: (v) => !!(v.claudeAiOauth?.refreshToken || v.claudeAiOauth?.accessToken) },
  codex: { file: ".codex/auth.json", has: (v) => !!(v.tokens?.refresh_token || v.tokens?.access_token || v.OPENAI_API_KEY) },
};

/** detectLogins 와 같은 답 모양. 파일이 없으면 로그인 전, 읽을 수 없으면 «모름» 이다. */
export async function guestLogins(keys: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<{ logins: Record<string, boolean | null>; slow: string[] }> {
  const home = path.join(env.LIVELY_GUEST_HOMES || "", `box_${guestMember(env)}`);
  const logins: Record<string, boolean | null> = {};
  for (const k of keys) {
    const f = Object.hasOwn(FILES, k) ? FILES[k] : undefined;
    if (!f) continue;
    try { logins[k] = f.has(JSON.parse(await fsp.readFile(path.join(home, f.file), "utf8"))); }
    catch (e) { logins[k] = (e as NodeJS.ErrnoException).code === "ENOENT" ? false : null; }
  }
  return { logins, slow: [] };
}

const owner = (): LivelyUser => ({ userId: guestMember() }) as LivelyUser;

/** 로그인 · 로그아웃을 그 사람 컨테이너에서 띄운다. 설치는 여기서 하지 않는다(앱이 게스트에 직접 설치한다). */
export async function launchGuestAi(ai: "claude" | "codex", action: "install" | "login" | "logout"): Promise<ChildProcessWithoutNullStreams> {
  if (action === "install") throw new Error("guest-install-from-app");
  const cli = action === "login" ? aiLoginArgv(ai) : ai === "claude" ? ["claude", "auth", "logout"] : ["codex", "logout"];
  const argv = sessionSpawnArgv(await ensureHarnessSeat(owner(), ai), ["env", "NO_OPEN_BROWSER=1", "BROWSER=none", "NO_COLOR=1", ...cli]);
  return spawn(argv[0]!, argv.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
}

/** 로그인에 쓰는 임시 자리인가(ai-login-run.ts 가 붙이는 이름). 사람의 세션이 아니라 목록에 올리지 않는다. */
export const isGuestSeat = (s: { label?: string | null; harness?: string | null }): boolean =>
  !!guestMember() && s.harness === "shell" && /^AI 로그인 \(/.test(s.label ?? "");

/** 에이전트가 다시 뜨면 앞서 쓰던 자리를 기억하지 못한다. 남아 있으면 치운다(남겨 두면 게스트가 쉬지 못한다). */
export async function sweepGuestSeats(list: () => Promise<{ id: string; label?: string | null; harness?: string | null }[]>): Promise<void> {
  const { killSession } = await import("../terminal/sessions.js");
  for (const s of (await list().catch(() => [])).filter(isGuestSeat)) await killSession(owner(), s.id, { admin: true }).catch(() => undefined);
}

/** 로그인에 쓴 컨테이너를 치운다. */
export const dropGuestSeat = (ai: string): Promise<void> => dropLoginSession(owner(), ai);
