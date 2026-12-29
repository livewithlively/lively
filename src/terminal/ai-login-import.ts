// 앱이 **그 사람의 컴퓨터에서** 받은 AI 로그인을 넘겨받는다 (#6015, 원준 2026-12-09 «지피티 그 방식으로 바꾸자»).
//
// ── 왜 ──────────────────────────────────────────────────────────────────────
//  ChatGPT(Codex)를 서버에서 로그인시키는 길은 기기 코드(`codex login --device-auth`)뿐이었다 — 기본 브라우저 로그인은
//  `127.0.0.1:1455` 로 돌아오는데 사람 브라우저는 서버의 그 주소에 닿지 못한다(harness-death-kills-session-1516).
//  그런데 기기 코드는 ChatGPT 보안 설정에서 **따로 켜야** 하고, 회사 · 학교 계정은 워크스페이스 관리자만 켤 수 있다 —
//  그 화면의 문구에서 사람들이 처음 설정을 멈췄다. 그래서 데스크톱 앱이 그 사람 컴퓨터에서 기본 로그인을 돌리고
//  (브라우저가 자기 컴퓨터로 돌아오니 그대로 끝난다) 결과 파일만 여기로 올린다. OpenAI 문서가 화면 없는 서버에
//  로그인 파일을 옮겨 쓰는 길을 안내한다(developers.openai.com/codex/auth).
//  서버 쪽 릴레이(돌아오는 주소를 판의 1455 에 넘기기)는 매니지드에서 못 쓴다 — 판은 루프백이 막혀 있고
//  (lvly-cloud taskop TASK_IP_DENY), 한 서버에서 로그인이 한 번에 하나뿐이다(실측 codex-browser-login-callback-relay-measured-2026-12-09).
//
// ── 무엇 ────────────────────────────────────────────────────────────────────
//  · 받는 것은 codex 의 `auth.json` 한 통 · 용도 둘(login = 내 세션의 로그인 · headless = 자료 정리 승인)뿐이다.
//  · 저장은 **기기 코드 로그인이 쓰던 그 함수**가 한다(login-job 의 멤버 홈 설치 · headless-connect 의 자격 저장) —
//    두 길의 결과가 같은 자리에 같은 모양으로 놓인다.
//  · 브라우저 로그인은 파일에 OpenAI API 키 칸을 더 채우려 한다(기기 코드는 비운다 — codex-rs login/server.rs
//    obtain_api_key). 그 칸은 **비워서** 둔다: 쓰지 않는 키를 서버에 두지 않고, 두 길의 파일을 같게 한다.
//  · 서로 다른 로그인 둘이 필요하다 — 한 로그인 파일을 세션과 자료 정리가 같이 쓰면 한쪽의 갱신이 다른 쪽을
//    무효화한다(headless-login-flow 머리말). 그래서 앱은 용도마다 따로 로그인해 따로 올린다.
//  ⚠ 값은 어디에도 되돌리지 않는다 — 응답 · 오류 문장 · 로그.
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { isAppPrincipal } from "../browser/relay.js";
import { CREDENTIAL_SECRET_MAX, parseCodexAuth } from "../org/credentials/codex-auth.js";
import { redactSecrets } from "./login-job-script.js";

/** 앱이 넘길 수 있는 AI — 지금은 codex 하나(claude 는 서버에서 그대로 된다). */
export const IMPORT_HARNESSES = ["codex"] as const;
export type ImportHarness = (typeof IMPORT_HARNESSES)[number];
export type ImportPurpose = "login" | "headless";
/** 멤버 홈에 놓는 자리 — 판의 표(login-job-script LOGIN_JOB_SPECS["login:codex"].files)와 같아야 한다(시험이 못박는다). */
export const CODEX_AUTH_PATH = ".codex/auth.json";
/** 받는 파일의 상한(바이트) — 자료 정리 자격의 상한과 같다(codex-auth CREDENTIAL_SECRET_MAX). 용도에 따라 달리 두지 않는다. */
export const IMPORT_MAX = CREDENTIAL_SECRET_MAX;

export interface AiLoginImportDeps {
  /** 이 서버가 넘겨받을 수 있나 — 기기 코드 로그인이 판으로 도는 서버(매니지드)와 같은 조건. */
  usable(harness: string): Promise<boolean>;
  /** 로그인 파일을 멤버 홈에 둔다(login-job 의 그 함수). */
  installLogin(o: { memberId: string; harness: ImportHarness; files: Array<{ path: string; content: string }>; account: null }): Promise<void>;
  /** 자료 정리 자격을 저장한다(headless-connect 의 그 함수 — 실행 멤버 채우기 포함). */
  storeHeadless(o: { user: LivelyUser; memberId: string; harness: ImportHarness; secret: string }): Promise<{ ok: true; runner: string } | { ok: false; error: string }>;
}

const REAL_DEPS: AiLoginImportDeps = {
  usable: async (h) => (await import("./login-job.js")).loginImportUsable(h),
  installLogin: async (o) => (await import("./login-job.js")).installLoginCredential(o),
  storeHeadless: async (o) => {
    const hc = await import("../org/credentials/headless-connect.js");
    const r = await hc.storeHeadlessCredential({
      memberId: o.memberId, harness: o.harness, secret: o.secret, actor: o.memberId,
      isAdmin: await hc.headlessAdminFor(o.user, o.memberId),
    });
    return r.ok ? { ok: true, runner: r.runner } : { ok: false, error: r.error };
  },
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * (순수) 받은 파일을 본다 — 통과하면 **저장할 글**(API 키 칸을 비운 것).
 *  ChatGPT 로그인 파일만 받는다: 계정을 가를 수 있고(parseCodexAuth) · 액세스 · 리프레시 토큰이 다 있어야 한다.
 *  리프레시 토큰이 없으면 한 시간쯤 뒤 서버의 세션이 조용히 죽는다 — 그런 파일을 «연결됨» 으로 받지 않는다.
 */
export function checkCodexAuthImport(raw: unknown): { ok: true; content: string; account: string } | { ok: false; error: string } {
  const BAD = "ChatGPT 로그인 정보를 읽지 못했습니다. 다시 시도하세요.";
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: BAD };
  if (Buffer.byteLength(raw, "utf8") > IMPORT_MAX) return { ok: false, error: "ChatGPT 로그인 정보의 크기가 너무 큽니다. 다시 시도하세요." };
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return { ok: false, error: BAD }; }
  if (!isObj(v)) return { ok: false, error: BAD };
  const info = parseCodexAuth(raw);
  const tokens = isObj(v.tokens) ? v.tokens : null;
  const has = (k: string): boolean => !!tokens && typeof tokens[k] === "string" && !!(tokens[k] as string).trim();
  if (!info || info.mode !== "chatgpt" || !has("access_token") || !has("refresh_token")) {
    return { ok: false, error: "ChatGPT 계정으로 로그인한 정보가 아닙니다. ChatGPT 계정으로 다시 로그인하세요." };
  }
  //  API 키 칸은 비운다(머리말) — 기기 코드 로그인이 남기는 파일과 같은 모양(null)이다.
  const out: Record<string, unknown> = { ...v };
  if ("OPENAI_API_KEY" in out) out.OPENAI_API_KEY = null;
  //  줄바꿈 · 들여쓰기 없이 적는다 — 상한 그대로 받은 파일이 저장할 때 상한을 넘지 않게(자료 정리 쪽 저장이 같은 상한을 본다).
  return { ok: true, content: JSON.stringify(out), account: info.email ?? info.accountId ?? "" };
}

/** 본문 → 입력. 모르는 칸은 읽지 않는다. */
function inputOf(body: unknown): { harness: ImportHarness; purpose: ImportPurpose; auth: unknown } {
  const b = isObj(body) ? body : {};
  //  글만 본다 — `["codex"]` 같은 값을 글로 바꿔 읽지 않는다.
  const harness = typeof b.harness === "string" ? b.harness : "";
  if (!(IMPORT_HARNESSES as readonly string[]).includes(harness)) throw new HttpError(400, "이 AI 는 앱에서 로그인을 넘겨받지 않습니다.");
  const purpose = b.purpose;
  if (purpose !== "login" && purpose !== "headless") throw new HttpError(400, "purpose 는 login · headless 중 하나입니다.");
  return { harness: harness as ImportHarness, purpose, auth: b.auth };
}

/** 이 사람이 앱 로그인을 넘길 수 있나(목록의 `appLogin` 표시) — 못 재면 아니다(화면은 종전 길을 쓴다). */
export async function aiLoginImportUsable(harness: string, inject: Partial<AiLoginImportDeps> = {}): Promise<boolean> {
  if (!(IMPORT_HARNESSES as readonly string[]).includes(harness)) return false;
  const d = { ...REAL_DEPS, ...inject };
  try { return (await d.usable(harness)) === true; } catch { return false; }
}

/**
 * 앱이 올린 로그인 하나를 저장한다. 답에는 `{ ok:true }` 뿐이다.
 *  실패: 400 입력 · 401 사람 아님 · 403 앱 토큰 · 409 이 서버는 넘겨받지 않음 · 422 자격 저장 거절 · 500 멤버 홈 쓰기 실패.
 */
export async function importAiLogin(user: LivelyUser, body: unknown, inject: Partial<AiLoginImportDeps> = {}): Promise<{ ok: true }> {
  const me = user?.userId;
  if (!me) throw new HttpError(401, "인증이 필요합니다");
  //  앱 토큰 · 앱 서버는 그 사람의 userId 를 달고 온다 — 그 토큰으로 그 사람의 AI 로그인을 바꿔 끼우지 못한다.
  if (isAppPrincipal(user)) throw new HttpError(403, "앱 토큰으로는 AI 로그인을 넘길 수 없습니다");
  const d = { ...REAL_DEPS, ...inject };
  const inp = inputOf(body);
  if (!(await aiLoginImportUsable(inp.harness, d))) throw new HttpError(409, "이 서버는 앱에서 로그인을 넘겨받지 않습니다. 코드로 로그인해 주세요.");
  const c = checkCodexAuthImport(inp.auth);
  if (!c.ok) throw new HttpError(400, c.error);
  if (inp.purpose === "headless") {
    const r = await d.storeHeadless({ user, memberId: me, harness: inp.harness, secret: c.content });
    if (!r.ok) throw new HttpError(422, redactSecrets(r.error).slice(0, 200));
    logger.info({ member: me, harness: inp.harness, stored: true, runner: r.runner, via: "app" }, "headless: 앱 로그인 저장");
    return { ok: true };
  }
  try {
    await d.installLogin({ memberId: me, harness: inp.harness, files: [{ path: CODEX_AUTH_PATH, content: c.content }], account: null });
  } catch (e) {
    //  사유는 멤버 파일 op 의 오류 문장이다(경로 · 코드) — 자격 값은 거기 없지만 한 번 더 가린다.
    throw new HttpError(500, `로그인 정보를 저장하지 못했습니다. ${redactSecrets(String((e as Error)?.message ?? e)).slice(0, 160)}`);
  }
  logger.info({ member: me, harness: inp.harness, via: "app" }, "ai-login: 앱 로그인 설치");
  return { ok: true };
}
