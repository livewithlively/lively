// 게스트의 홈에 중앙이 빌려준 AI 로그인을 둔다 (#6745).
//  중앙에 한 번 로그인해 두면 내 컴퓨터의 격리 실행도 그 계정으로 돈다. 오는 것은 몇 시간짜리 접근 토큰뿐이고 갱신 토큰은 중앙을 떠나지 않는다. 언제 주는지는 서버(ai-accounts/guest-login)가 정한다.
//  사람이 게스트에서 직접 로그인했으면(갱신 토큰이나 API 키가 있다) 그 사람이 고른 것이다. 건드리지 않는다.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { memberSlug, osUsername } from "../terminal/terminal-isolation.js";
import { memberNodeJson } from "../terminal/terminal-member-fs.js";
import { MEMBER_HOME_BASE } from "../terminal/terminal-transcript.js";
import { perTenantState } from "../org/tenant-context.js";
import { cleanModelMenu, type ModelMenu } from "../terminal/harness-models.js";
import { guestMember, launchGuestAi } from "./guest-ai.js";

export type LentAi = "claude" | "codex";
/** own = 게스트에서 직접 로그인한 것이 있다 · lent = 빌려준 것이 있다 · none = 로그인이 없다. */
export type LentState = "own" | "lent" | "none";

/**
 * 파일 도우미 안에서 도는 글. put 이 있으면 그 로그인으로 바꾸고, clear 면 빌려준 것을 지우고, 둘 다 없으면 보기만 한다.
 *  클로드의 자격 파일에는 그 사람이 게스트에서 연결한 MCP 서버의 로그인도 함께 있다 — 모델 로그인만 바꾼다. 읽을 수 없는 파일은 무엇인지 몰라 그대로 둔다.
 */
export const LEND_JS = `
const fs=require("fs"),path=require("path");let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{
const a=JSON.parse(d),say=v=>process.stdout.write(JSON.stringify(v)),claude=a.ai==="claude";
const dir=path.join(a.home,claude?".claude":".codex"),f=path.join(dir,claude?".credentials.json":"auth.json");
try{
let cur=null;try{cur=JSON.parse(fs.readFileSync(f,"utf8"))}catch(e){if(e.code!=="ENOENT")throw e}
const has=!!(cur&&(claude?cur.claudeAiOauth:cur.tokens)),own=!!(cur&&(claude?cur.claudeAiOauth&&cur.claudeAiOauth.refreshToken:(cur.tokens&&cur.tokens.refresh_token)||cur.OPENAI_API_KEY));
if(own)return say({state:"own"});
const save=v=>{fs.mkdirSync(dir,{recursive:true,mode:0o700});const t=f+"."+process.pid+".tmp";try{fs.writeFileSync(t,JSON.stringify(v),{mode:0o600,flag:"wx"});fs.renameSync(t,f)}finally{fs.rmSync(t,{force:true})}};
if(a.put){save(claude?{...cur,claudeAiOauth:a.put.claudeAiOauth}:a.put);return say({state:"lent"})}
if(!a.clear||!has)return say({state:has?"lent":"none"});
const rest={...cur};if(claude)delete rest.claudeAiOauth;
if(claude&&Object.keys(rest).length)save(rest);else fs.rmSync(f,{force:true});
say({state:"none"})
}catch(e){say({error:e.code||"unreadable"})}});`;

async function ask(ai: LentAi, o: { put?: unknown; clear?: true }, run: typeof memberNodeJson): Promise<LentState> {
  const me = osUsername(memberSlug(guestMember()));
  const r = await run<{ state?: LentState; error?: string }>(me, LEND_JS, { ai, home: `${MEMBER_HOME_BASE}/${me}`, ...o }, { timeoutMs: 15_000 });
  if (!r.state) throw new Error(`게스트의 로그인 파일을 다루지 못했습니다(${r.error ?? "?"})`);
  return r.state;
}
// 로그인과 함께 받은 공개 목록만 잠시 기억한다. 코덱스 자체 캐시에는 쓰지 않는다.
const borrowed = perTenantState(() => ({ menu: null as ModelMenu | null }));
export const guestCodexMenu = (local: ModelMenu | null): ModelMenu | null => local ?? (guestMember() ? borrowed().menu : null);

/** 서버가 준 로그인 파일(글)을 둔다. null 이면 앞서 빌려준 것을 지운다. */
export async function lendLogin(a: Record<string, unknown>, run: typeof memberNodeJson = memberNodeJson): Promise<{ state: LentState }> {
  if (a.ai !== "claude" && a.ai !== "codex") throw new Error("지원하지 않는 AI 입니다");
  const state = await ask(a.ai, typeof a.file === "string" ? { put: JSON.parse(a.file) } : { clear: true }, run);
  if (a.ai === "codex") borrowed().menu = state === "lent" ? cleanModelMenu(a.menu) : null;
  return { state };
}
export const lentState = (ai: LentAi, run: typeof memberNodeJson = memberNodeJson): Promise<LentState> => ask(ai, {}, run);
/** 이 게스트에서 빌려준 로그인을 그만 쓴다. 도구의 로그아웃은 서버에 있는 토큰까지 거둘 수 있어, 빌린 것은 파일만 지운다. 지웠으면 true. */
export const dropLent = async (ai: LentAi): Promise<boolean> => (await lentState(ai)) === "lent" && (await lendLogin({ ai, file: null })).state === "none";

/** 로그인 · 로그아웃을 띄운다 — 빌린 로그인의 로그아웃은 도구를 부르지 않는다. */
export async function launchOnGuest(ai: LentAi, action: "install" | "login" | "logout"): Promise<ChildProcessWithoutNullStreams> {
  if (action === "logout" && (await dropLent(ai))) return spawn(process.execPath, ["-e", ""], { stdio: ["pipe", "pipe", "pipe"] });
  return launchGuestAi(ai, action);
}
