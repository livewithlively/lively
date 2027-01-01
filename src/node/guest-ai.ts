// 고객 기기의 게스트에서 AI 로그인 (#6707).
//  게스트의 세션은 격리 컨테이너 안에서 돌고 하네스 실행 파일도 그 안에만 있다. 그래서 로그인 CLI 는 그 사람 홈이 붙은 컨테이너에서
//  띄운다. 로그인 여부는 그 홈의 자격 파일이 있는지로 본다. 자격의 값은 있는지만 확인하고 어디에도 싣지 않는다.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { LivelyUser } from "../context.js";
import { aiLoginArgv } from "../terminal/ai-login-flow.js";
import { ensureHarnessSeat, dropLoginSession } from "../terminal/ai-login-run.js";
import { sessionSpawnArgv } from "../terminal/session-exec.js";
import { memberSlug, osUsername } from "../terminal/terminal-isolation.js";
import { memberNodeJson } from "../terminal/terminal-member-fs.js";
import { MEMBER_HOME_BASE } from "../terminal/terminal-transcript.js";
import { codexModelsCacheFile, parseCodexModelsCache, type ModelMenus } from "../terminal/harness-models.js";

/** 게스트 관리 프로세스가 정해 준 구성원. 게스트가 아니면 빈 문자열이다. */
export const guestMember = (env: NodeJS.ProcessEnv = process.env): string => env.LIVELY_GUEST_MEMBER || "";

// 관리 프로세스와 세션의 홈이 다르다. 구성원의 파일 도우미 안에서 캐시를 열고
// 계정 정보와 모델별 긴 지시문은 빼고 메뉴에 필요한 필드만 돌려준다.
const GUEST_MODELS_JS = `
const fs = require("node:fs");
let input = "";
process.stdin.on("data", c => input += c).on("end", () => {
  const { file } = JSON.parse(input);
  const send = v => process.stdout.write(JSON.stringify(v));
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return send(null);
    const { models } = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (!Array.isArray(models)) return send(null);
    send({ models: models.filter(m => m?.visibility === "list" && typeof m.slug === "string").map(m => ({
      slug: m.slug, visibility: m.visibility, priority: typeof m.priority === "number" ? m.priority : null,
      supported_reasoning_levels: Array.isArray(m.supported_reasoning_levels)
        ? m.supported_reasoning_levels.filter(l => typeof l?.effort === "string").map(l => ({ effort: l.effort })) : []
    })) });
  } catch (e) { send(e.code === "ENOENT" ? { missing: true } : null); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
});`;

/** 연결마다 새로 시작한다. 바뀌었을 때만 보고하고, 읽기 실패·쓰는 중에는 지난 메뉴를 유지한다. */
export function guestModelPoll(run: typeof memberNodeJson = memberNodeJson): () => Promise<ModelMenus | undefined> {
  const me = osUsername(memberSlug(guestMember()));
  const file = codexModelsCacheFile(`${MEMBER_HOME_BASE}/${me}`);
  let previous = "{}";
  return async () => {
    const data = await run<{ missing?: boolean; models?: unknown } | null>(me, GUEST_MODELS_JS, { file }, { timeoutMs: 10_000 }).catch(() => null);
    if (!data) return;
    const codex = data.missing ? null : parseCodexModelsCache(JSON.stringify(data));
    const menus: ModelMenus = codex ? { codex } : {};
    const key = JSON.stringify(menus);
    if (key === previous) return;
    previous = key;
    return menus;
  };
}

/** 로그인 여부. 자격은 그 사람의 파일 도우미 안에서만 열어 보고 «있다 · 없다 · 모른다» 만 받는다. */
export const LOGINS_JS = `
const fs=require("fs");let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const a=JSON.parse(d),out={};
const F={claude:[".claude/.credentials.json",v=>!!(v.claudeAiOauth?.refreshToken||v.claudeAiOauth?.accessToken)],codex:[".codex/auth.json",v=>!!(v.tokens?.refresh_token||v.tokens?.access_token||v.OPENAI_API_KEY)]};
for(const k of a.keys)if(Object.hasOwn(F,k))try{out[k]=F[k][1](JSON.parse(fs.readFileSync(a.home+"/"+F[k][0],"utf8")))}catch(e){out[k]=e.code==="ENOENT"?false:null}
process.stdout.write(JSON.stringify(out))});`;
/** detectLogins 와 같은 답 모양. 파일이 없으면 로그인 전, 읽을 수 없으면 «모름» 이다. */
export async function guestLogins(keys: readonly string[], run: typeof memberNodeJson = memberNodeJson): Promise<{ logins: Record<string, boolean | null>; slow: string[] }> {
  const me = osUsername(memberSlug(guestMember()));
  const got = await run<Record<string, unknown>>(me, LOGINS_JS, { keys, home: `${MEMBER_HOME_BASE}/${me}` }).catch(() => ({} as Record<string, unknown>));
  return { logins: Object.fromEntries(keys.filter((k) => k === "claude" || k === "codex").map((k) => [k, typeof got?.[k] === "boolean" ? got[k] as boolean : null])), slow: [] };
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

let warming: ReturnType<typeof setTimeout> | null = null, warmed = false;
/**
 * 첫 세션이 라이블리의 도구와 훅을 심느라 오래 걸리지 않게 미리 심는다. 세션을 만들 때 심으므로(createSession) 임시 자리를 한 번 만들었다 치우면 된다.
 *  AI 도구가 설치될 때마다 불린다. 이어서 설치되는 도구가 있으면 그것까지 기다렸다가 한 번만 한다. 그사이 세션을 열면 그 세션이 같은 일을 기다린다.
 */
export function warmGuest(d = { seat: () => ensureHarnessSeat(owner(), WARM), drop: () => dropLoginSession(owner(), WARM), waitMs: 3000 }): void {
  if (warmed) return;
  if (warming) clearTimeout(warming);
  warming = setTimeout(() => {
    warming = null; warmed = true;
    //  자리를 못 만들었으면 다음 설치 때 다시 해 본다. 심다가 실패한 것은 여기까지 알려 오지 않는다(createSession). 그때는 첫 세션이 스스로 심는다.
    void d.seat().finally(d.drop).catch(() => { warmed = false; });
  }, d.waitMs);
  warming.unref();
}
const WARM = "준비";
