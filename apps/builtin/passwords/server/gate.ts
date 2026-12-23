// 암호 관리(#5918) — «사람만» 문. 칸을 보고 · 고치고 · 기기를 등록하는 일은 AI 가 할 수 없어야 한다.
//
//  하네스(AI)는 구성원의 bearer 토큰을 쥐고 REST 를 그대로 칠 수 있다(channel-policy.ts requireHumanSession 머리말 — 실측).
//  그래서 «MCP 가 아니다» 만으로는 부족하고, 다음 둘만 사람으로 친다:
//   ① 웹 로그인 세션(쿠키 · tokenSource "session") — 브라우저나 데스크톱 앱 화면에 사람이 로그인한 것.
//   ② 사람의 기기 로그인 토큰(device-cli · 라이블리 데스크톱)으로 온 요청 + **등록된 기기의 서명**(x-lively-vault-sig).
//      서명 열쇠는 그 기기의 키체인(safeStorage)에 잠겨 있어 같은 컴퓨터의 AI 도 꺼내지 못한다 — 데스크톱 앱 메인만 서명한다.
//  기기 등록은 ①(웹 로그인 세션)에서만 한다 — 이미 등록된 기기의 서명(②)으로 제 열쇠를 다시 올리는 것은 받는다(같은 열쇠면 그대로).
//   ⚠ «기기 로그인 토큰 이름표» 를 사람의 증거로 쓰지 않는다 — 기기 로그인 승인(device_approve)은 일반 구성원 토큰으로도 되므로
//    AI 가 제 토큰으로 승인해 그 이름표의 토큰을 만들 수 있다(격리 리뷰 2026-12-05). 그래서 종전 초안의 «등록된 기기가 없으면 기기
//    로그인 토큰으로 첫 기기 등록» 은 뺐다. ②도 토큰 이름표가 아니라 **기기 서명**이 증거다(열쇠는 키체인에 있고 등록은 ①로만 된다).
//   ⚠ 관리 권한 토큰은 org_session_mint 로 웹 세션을 만들 수 있다 — 관리자 AI 는 이 문을 지날 수 있다(제품 전체의 «사람만» 문과 같은 한계).
import type { BigBody, BuiltinRequest } from "../../../../src/apps/builtin-contract.js";
import type { LivelyUser } from "../../../../src/context.js";
import { lively } from "./lively.js";
import { requestMessage, sha256Hex, verifySig } from "./seal.js";
import { deviceByKey, seeDevice, type VaultDevice } from "./store.js";

/** 이 앱의 라우트가 서는 자리. 데스크톱 앱이 이 주소까지 넣어 서명한다. */
export const VAULT_BASE = "/api/ui/vault";
export const VAULT_SIG_HEADER = "x-lively-vault-sig";
const SKEW_MS = 120_000;

export const HUMAN_ONLY =
  "암호 관리는 사람만 열고 고칠 수 있습니다 — 웹에 로그인한 화면이나 등록된 데스크톱 앱에서 하세요(AI · 토큰 경로는 막혀 있습니다).";

export interface VaultHuman { member: string; via: "session" | "device"; device: VaultDevice | null }

type SignedRequest = Pick<BuiltinRequest, "method" | "path" | "headers" | "body">;

/** 서명 글에 넣는 본문 — GET 은 빈 글, 그 밖은 받은 JSON 을 다시 글로(화면도 같은 규칙으로 서명한다). */
export function bodyTextOf(req: { method: string; body?: unknown }): string {
  return req.method.toUpperCase() === "GET" ? "" : JSON.stringify(req.body ?? {});
}

/** x-lively-vault-sig = <key_id>.<ms>.<서명> 이 이 사람의 등록된 기기 것인가. */
export async function signedDevice(req: SignedRequest, member: string, now = Date.now()): Promise<VaultDevice | null> {
  const h = String(req.headers[VAULT_SIG_HEADER] || "");
  const m = /^([0-9a-f]{24})\.(\d{12,14})\.([A-Za-z0-9_-]{80,90})$/.exec(h);
  if (!m) return null;
  const ts = Number(m[2]);
  if (!(Math.abs(now - ts) <= SKEW_MS)) return null;
  const dev = await deviceByKey(member, m[1] as string);
  if (!dev) return null;
  const msg = requestMessage(req.method, VAULT_BASE + req.path, ts, sha256Hex(bodyTextOf(req)));   // 경로는 쿼리 없이(화면이 붙이는 워크스페이스 표 lvly_ws 등은 서명 밖)
  if (!verifySig(dev.sign_pub, msg, m[3] as string)) return null;
  void seeDevice(dev.id).catch(() => {});
  return dev;
}

function plainMember(user: LivelyUser | undefined): string {
  if (!user?.userId) throw lively.error(401, "인증이 필요합니다");
  if (lively.isAppPrincipal(user) || user.oauthClientId || user.toolCeiling != null || user.appAddress != null) throw lively.error(403, HUMAN_ONLY);
  return user.userId;
}

/** 사람 문 — 웹 로그인 세션, 또는 사람의 기기 로그인 토큰 + 등록된 기기의 서명. */
export async function requireVaultHuman(req: SignedRequest, user: LivelyUser | undefined): Promise<VaultHuman> {
  const member = plainMember(user);
  const device = await signedDevice(req, member);
  if (user?.tokenSource === "session") return { member, via: "session", device };
  if (device && user?.tokenSource === "db" && await lively.isPersonalLoginToken(user as LivelyUser)) return { member, via: "device", device };
  throw lively.error(403, HUMAN_ONLY);
}

export const REGISTER_NEEDS_SESSION =
  "새 컴퓨터 등록은 웹에 로그인한 화면에서만 합니다 — 데스크톱 앱이 토큰으로 로그인돼 있으면 계정(이메일)으로 다시 로그인한 뒤 [이 컴퓨터 등록]을 누르세요.";

/**
 * 다른 컴퓨터 승인 — 원래 컴퓨터가 잠긴 꾸러미(내 로그인 전부)를 올린다(상한 2MB · pair.ts MAX_BUNDLE_BYTES).
 *  데스크톱 앱의 서명 머리글이 없는 요청은 읽기 전에 돌려보낸다. 여기서는 모양만 본다 — 서명이 맞는지는 라우트가 본다.
 */
export const PAIR_BODY: BigBody = {
  path: "/pair", limit: "3mb",
  refuse: (req) => (req.method !== "POST" || /^[0-9a-f]{24}\.\d+\.[A-Za-z0-9_-]+$/.test(String(req.headers[VAULT_SIG_HEADER] || "")) ? null : "이 일은 라이블리 데스크톱 앱의 [암호 관리]에서만 합니다"),
};
