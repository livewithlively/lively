// 데스크톱 앱이 **이 서버의 브라우저 로그인**을 넘겨받는 입구(#6238 · 상민 2026-12-14 «1번 ㄱㄱ»).
//
//  왜: 셀프호스팅(회사 서버)에서 데스크톱 앱은 [서버 주소로 연결](기기 코드)로 **토큰**만 받았다. 그 토큰은 그 컴퓨터의 AI 도구
//   (CLI · MCP)가 쓰는 파일과 같아서 서버는 사람과 AI 를 가르지 못하고, «사람만» 하는 일(암호 관리에 이 컴퓨터 등록 —
//   apps/builtin/passwords/server/gate.ts REGISTER_NEEDS_SESSION)을 막는다. 그래서 셀프호스팅에서는 암호 관리를 쓸 길이 없었다.
//   매니지드는 계정 서버의 [Lively 앱 열기](#6004)로 사람 로그인을 받는다 — 이 입구가 그 셀프호스팅 판이다.
//   앱 창은 이 사람 로그인(웹 세션)으로 열고, 토큰은 AI 도구용으로 남는다.
//
//  모양(계정 서버 lvly-cloud control/src/appdl.ts DESKTOP_HANDBACK 과 같은 127.0.0.1 + PKCE —
//   앱 desktop/main/browser-login.mjs 가 두 곳에 같은 코드로 붙는다):
//   ① 앱: verifier · challenge = S256(verifier) · state. 127.0.0.1:<port> 에서 기다리며 브라우저로
//      GET /api/ui/desktop-login?port=&challenge=&state= 를 연다.
//   ② 이 서버: **[계속] 화면을 언제나 먼저** 보인다(아래 ⚠).
//   ③ [계속](같은 출처 POST): 로그인돼 있으면 challenge 에 묶인 1회용 코드를 만들어 303 http://127.0.0.1:<port>/lively-login?code=&state=.
//      로그인 안 돼 있으면 세 값을 쿠키에 쥐고 로그인 화면(/ui/?desktop_login=1#/login)으로 — 로그인한 화면이 값 없이 이 입구로
//      돌아오면(web/main.ts boot) 쿠키의 값으로 **[계속] 화면을 다시** 보인다. 코드는 언제나 [계속] POST 에서만 나간다.
//   ④ 앱: POST /api/ui/desktop-login/exchange {code, code_verifier} → 이 서버의 웹 세션(사람 로그인).
//
//  ⚠ 계정 서버와 다른 점 — **묻지 않고 넘기는 길이 없다.** 앱이 연 탭과, 이 컴퓨터의 다른 프로그램(AI 포함)이 `open <주소>` 로 연 탭은
//   브라우저가 똑같이 Sec-Fetch-Site: none 으로 보낸다(#6004 실측). 묻지 않으면 AI 가 제 verifier 로 판을 열어 사람 브라우저의 로그인을
//   제 포트로 받아 갈 수 있다(127.0.0.1 의 빈 포트는 AI 도 기다릴 수 있는 자리다). 그래서 사람의 [계속] 한 번을 언제나 거친다.
//  ⚠ 쥠 쿠키를 믿고 넘기지 않는다(격리 리뷰 2026-12-14) — http 배포에서는 __Host- 를 못 쓰고 쿠키는 포트로 갈리지 않아, 같은 호스트의
//   다른 포트에 띄운 페이지가 그 이름의 쿠키를 심을 수 있다(서버가 준 값을 curl 로 받아 심을 수도 있다). 그래서 쿠키로 돌아온 길도 [계속] 을 거친다 —
//   코드가 나가는 곳은 사람 브라우저의 세션 쿠키를 실은 같은 출처 POST 하나뿐이다.
//  ⚠ 매니지드(LIVELY_LOGIN_REDIRECT_URL — 계정이 컨트롤플레인에 있다)에서는 열지 않는다(404) — 앱은 계정 서버로 넘겨받는다.
import { dataStores } from "../db/data-stores.js";
import crypto from "node:crypto";
import express from "express";
import type pg from "pg";
import type { IncomingHttpHeaders } from "node:http";
import { itemsPool, type Db } from "../db/client.js";
import { audit, sha256 } from "../org/store/audit.js";
import { wrap } from "../http/rest-util.js";
import { gatewayUrlForRequest } from "../gateway-url.js";
import { createSession, parseSessionCookie, userFromSession } from "./sessions.js";
import { AI_SURFACE_REFUSAL, fromAiSurface } from "./ai-surface.js";

export const DESKTOP_LOGIN_PATH = "/api/ui/desktop-login";
export const DESKTOP_EXCHANGE_PATH = "/api/ui/desktop-login/exchange";
/** 앱이 기다리는 경로 — 앱(desktop/main/browser-login.mjs LOOPBACK_PATH) · 계정 서버와 같은 값. */
export const LOOPBACK_PATH = "/lively-login";
export const DESKTOP_LOGIN_COOKIE = "lively_desktop_login";
export const DESKTOP_LOGIN_COOKIE_TTL_S = 600;
/** 앱이 OS 에게서 받는 빈 포트의 범위(계정 서버 DESKTOP_LOGIN_PORT_MIN 과 같다) — 그 아래는 늘 떠 있는 서비스의 자리라 코드를 보내지 않는다. */
export const DESKTOP_LOGIN_PORT_MIN = 32768;
/** 1회용 코드의 수명 — 탭이 127.0.0.1 로 넘어가고 앱이 바꾸는 한 번이면 충분하다(계정 서버 HANDOFF_TTL_SEC 과 같은 5분). */
export const DESKTOP_CODE_TTL_MS = 5 * 60_000;
/** 로그인 안 된 브라우저가 [계속] 뒤에 가는 곳 — 로그인을 마친 화면이 표지(desktop_login=1)를 보고 이 입구로 돌아온다. */
export const DESKTOP_LOGIN_RETURN = "/ui/?desktop_login=1#/login";

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;          // base64url(sha256) 의 길이
const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/;
const CODE_RE = /^[A-Za-z0-9_-]{43}$/;               // 앱(browser-login.mjs CODE_RE)이 받는 꼴 — 32바이트 base64url
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;     // RFC 7636 §4.1

export interface DesktopLoginAsk { port: number; challenge: string; state: string }

/** **순수** — 앱이 실어 보낸 세 값. 하나라도 꼴이 틀리면 null. 포트는 다섯 자리 DESKTOP_LOGIN_PORT_MIN~65535. */
export function parseDesktopLogin(port: unknown, challenge: unknown, state: unknown): DesktopLoginAsk | null {
  const p = typeof port === "string" && /^\d{5}$/.test(port) ? Number(port) : NaN;
  if (!Number.isInteger(p) || p < DESKTOP_LOGIN_PORT_MIN || p > 65535) return null;
  if (typeof challenge !== "string" || !CHALLENGE_RE.test(challenge)) return null;
  if (typeof state !== "string" || !STATE_RE.test(state)) return null;
  return { port: p, challenge, state };
}
/** https 에서는 __Host- 쿠키(Secure · Path=/ · Domain 없음 — 형제 하위 도메인이 같은 이름으로 심을 수 없다). */
export function desktopLoginCookieName(secure: boolean): string { return secure ? `__Host-${DESKTOP_LOGIN_COOKIE}` : DESKTOP_LOGIN_COOKIE; }
/** 쿠키에 쥐는 꼴 — 세 값 모두 «.» 을 쓰지 않는 글자라 «.» 으로 잇는다. */
export function askToCookie(a: DesktopLoginAsk): string { return `${a.port}.${a.challenge}.${a.state}`; }
/** **순수** — 쿠키 값을 다시 읽는다(브라우저가 돌려주는 값이라 쓰는 순간 다시 거른다). */
export function askFromCookie(raw: unknown): DesktopLoginAsk | null {
  if (typeof raw !== "string" || raw.length > 260) return null;
  const parts = raw.split(".");
  return parts.length === 3 ? parseDesktopLogin(parts[0], parts[1], parts[2]) : null;
}
/** **순수** — 쿠키 머리줄에서 이름이 맞는 값 하나. */
export function readCookie(header: string | undefined, name: string): string | null {
  for (const part of String(header || "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}
/** 앱이 기다리는 주소 — 호스트는 언제나 127.0.0.1 이다(값이 정하는 것은 포트뿐). */
export function loopbackUrl(a: DesktopLoginAsk, code: string): string {
  return `http://127.0.0.1:${a.port}${LOOPBACK_PATH}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(a.state)}`;
}
/** PKCE S256 — base64url(sha256(verifier)). */
export function s256(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

const one = (v: string | string[] | undefined): string => String(Array.isArray(v) ? v[0] ?? "" : v ?? "").trim().toLowerCase();
/** **순수** — 미리 읽기 · 문서가 아닌 요청이 아닌가(주소창 · 링크 · 다른 프로그램이 연 탭은 모두 document · navigate 다). */
export function documentNavigation(h: IncomingHttpHeaders): boolean {
  if (/prefetch|prerender/.test(`${one(h["sec-purpose"])} ${one(h["purpose"])}`)) return false;
  const dest = one(h["sec-fetch-dest"]);
  if (dest && dest !== "document") return false;
  const mode = one(h["sec-fetch-mode"]);
  if (mode && mode !== "navigate") return false;
  return true;
}
/** **순수** — [계속] 의 POST 가 이 서버의 화면에서 왔나. Sec-Fetch-Site 가 있으면 same-origin, 없으면 Origin 이 이 주소여야 한다.
 *  Origin `null` 은 «출처를 숨겼다» 다(no-referrer 화면의 폼 POST) — Sec-Fetch-Site 가 same-origin 이라고 말할 때만 받는다(계정 서버 #6197 과 같다). */
export function confirmPostAllowed(h: IncomingHttpHeaders, selfOrigin: string): boolean {
  const site = one(h["sec-fetch-site"]);
  const origin = String(Array.isArray(h.origin) ? h.origin[0] ?? "" : h.origin ?? "").trim();
  if (origin && origin !== "null" && origin !== selfOrigin) return false;
  if (site) return site === "same-origin";
  return origin === selfOrigin;
}

const FONT = `'Apple SD Gothic Neo','Noto Sans KR','Malgun Gothic',-apple-system,BlinkMacSystemFont,system-ui,sans-serif`;
const shell = (body: string): string =>
  `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>라이블리</title></head>`
  + `<body style="font-family:${FONT};max-width:440px;margin:96px auto;padding:0 24px;color:#1f2328;line-height:1.6">${body}</body></html>`;
const escapeHtml = (s: string): string => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** 이어 갈 수 없을 때 — 앱에서 다시 시작하는 것 말고는 할 일이 없다. */
export const DESKTOP_LOGIN_BAD = shell(
  `<h1 style="font-size:20px;margin:0 0 8px">로그인을 이어 가지 못했습니다</h1>`
  + `<p style="margin:0;color:#57606a">라이블리 앱에서 다시 시도하세요.</p>`);
/** AI 웹 칸 — 이 입구를 쓰지 않는다(#6238). */
export const DESKTOP_LOGIN_AI_SURFACE = shell(
  `<h1 style="font-size:20px;margin:0 0 8px">AI 웹 칸에서는 로그인을 넘기지 않습니다</h1>`
  + `<p style="margin:0;color:#57606a">${escapeHtml(AI_SURFACE_REFUSAL)}</p>`);
/** 매니지드 — 이 입구를 쓰지 않는다. */
export const DESKTOP_LOGIN_NOT_HERE = shell(
  `<h1 style="font-size:20px;margin:0 0 8px">이 서버는 이 로그인을 쓰지 않습니다</h1>`
  + `<p style="margin:0;color:#57606a">라이블리 앱의 로그인 창에서 [Lively 앱 열기]로 로그인하세요.</p>`);

/**
 * [계속] 화면 — 숨은 칸의 값은 위 정규식을 통과한 글자(숫자 · base64url)뿐이라 그대로 싣는다.
 *  who 가 있으면(이 브라우저가 로그인돼 있다) 그 계정을 보인다. 사람이 시작하지 않은 탭이면 닫으라고 먼저 말한다.
 */
export function desktopLoginConfirmPage(a: DesktopLoginAsk, who: { email?: string | null } | null): string {
  const hidden = `<input type="hidden" name="port" value="${a.port}"><input type="hidden" name="challenge" value="${a.challenge}"><input type="hidden" name="state" value="${a.state}">`;
  const email = who && typeof who.email === "string" ? who.email.trim() : "";
  const lead = who
    ? `<p style="margin:0 0 8px">${email ? `<b>${escapeHtml(email)}</b> 계정으로` : "이 브라우저에 로그인된 계정으로"} 이 컴퓨터의 라이블리 앱에 로그인합니다.</p>`
    : `<p style="margin:0 0 8px">계속하면 로그인 화면으로 갑니다. 로그인을 마치면 이 컴퓨터의 라이블리 앱에 로그인됩니다.</p>`;
  return shell(
    `<h1 style="font-size:20px;margin:0 0 8px">라이블리 앱에 로그인</h1>${lead}`
    + `<p style="margin:0 0 20px;color:#57606a">라이블리 앱에서 직접 로그인을 시작하지 않았다면 누르지 말고 이 탭을 닫으세요.</p>`
    + `<form method="post" action="${DESKTOP_LOGIN_PATH}">${hidden}`
    + `<button type="submit" style="font:inherit;padding:8px 20px;border-radius:6px;border:0;background:#1f2328;color:#fff;cursor:pointer">계속</button>`
    + `</form>`);
}
/** [계속] 화면의 정책 — 폼은 이 입구로만, 그 제출이 이어지는 곳은 앱이 기다리는 127.0.0.1 까지만(브라우저는 리디렉트도 form-action 으로 견준다). */
export const DESKTOP_LOGIN_CONFIRM_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'";

// ── 저장 — 1회용 코드(평문은 저장하지 않는다 · challenge 에 묶인다) ─────────────────────
/** challenge 에 묶인 코드를 만든다. 평문은 한 번만 돌려주고 저장은 sha256 뿐이다. */
export async function issueDesktopCode(memberId: string, challenge: string, db: Db = itemsPool): Promise<string> {
  const code = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + DESKTOP_CODE_TTL_MS);
  await dataStores.auth(db).query(
    `INSERT INTO pending_desktop_login(code_hash, member_id, challenge, expires_at) VALUES($1,$2,$3,$4)`,
    [sha256(code), memberId, challenge, expiresAt.toISOString()],
  );
  await audit("pending_desktop_login", memberId, "issue", null, { member_id: memberId, expires_at: expiresAt.toISOString() },
    memberId, "web", db as unknown as pg.PoolClient);
  return code;
}

/**
 * 코드 + verifier → member_id. **원자적 소비**(사용 표시와 판정이 UPDATE 한 문장). verifier 가 틀리면 코드는 그대로 남는다
 *  (계정 서버와 같다 — 수명 5분이 상한이다). 실패 사유는 가르지 않는다(무인증 표면).
 */
export async function exchangeDesktopCode(code: string, verifier: string, meta?: { ip?: string | null }, db: Db = itemsPool): Promise<{ memberId: string } | null> {
  if (!CODE_RE.test(String(code ?? "")) || !VERIFIER_RE.test(String(verifier ?? ""))) return null;
  try { await dataStores.auth(db).query(`DELETE FROM pending_desktop_login WHERE expires_at < now() - interval '1 hour'`); } catch { /* 정리 실패는 교환과 무관 */ }
  const r = await dataStores.auth(db).query(
    `UPDATE pending_desktop_login SET used_at=now()
      WHERE code_hash=$1 AND challenge=$2 AND used_at IS NULL AND expires_at > now()
      RETURNING member_id`,
    [sha256(String(code)), s256(String(verifier))],
  );
  const row = r.rows[0] as { member_id: string } | undefined;
  if (!row) return null;
  //  발급과 교환 사이에 비활성이 됐거나 사람이 아닌 구성원이면 세션을 만들지 않는다(userFromSession 과 같은 기준).
  const m = await db.query(`SELECT state, kind FROM org_member WHERE id=$1`, [row.member_id]);
  const mm = m.rows[0] as { state?: string; kind?: string } | undefined;
  if (mm?.state !== "active" || mm?.kind !== "human") return null;
  await audit("pending_desktop_login", row.member_id, "exchange", null, { member_id: row.member_id, ip: meta?.ip ?? null },
    row.member_id, "web", db as unknown as pg.PoolClient);
  return { memberId: row.member_id };
}

// ── 라우트 ──────────────────────────────────────────────────────────────────
export interface DesktopLoginDeps {
  /** 매니지드 배포인가(계정이 컨트롤플레인에 있다) — 그러면 이 입구는 없다. */
  managed: () => boolean;
  /** 공개 주소가 https 인가(쿠키의 Secure · __Host-). */
  secure: () => boolean;
  /** 이 서버의 공개 출처 — [계속] POST 의 Origin 을 견준다. */
  selfOrigin: (req: express.Request) => Promise<string | null>;
  /** 이 브라우저에 로그인된 사람(웹 세션) — 없으면 null. */
  whoIs: (req: express.Request) => Promise<{ id: string; email: string | null } | null>;
  issue: (memberId: string, challenge: string) => Promise<string>;
  exchange: (code: string, verifier: string, meta: { ip: string | null }) => Promise<{ memberId: string } | null>;
  mintSession: (memberId: string, meta: { ip: string | null; userAgent: string | null }) => Promise<{ sessionId: string; expiresAt: Date }>;
  now?: () => number;
}

export const defaultDesktopLoginDeps: DesktopLoginDeps = {
  managed: () => !!process.env.LIVELY_LOGIN_REDIRECT_URL,
  secure: () => (process.env.PUBLIC_URL || "").startsWith("https"),
  selfOrigin: async (req) => {
    try { const u = await gatewayUrlForRequest(req); return u ? new URL(u).origin : null; } catch { return null; }
  },
  whoIs: async (req) => {
    const sid = parseSessionCookie(req.headers.cookie);
    if (!sid) return null;
    const u = await userFromSession(sid);
    return u ? { id: u.userId, email: u.email || null } : null;
  },
  issue: (memberId, challenge) => issueDesktopCode(memberId, challenge),
  exchange: (code, verifier, meta) => exchangeDesktopCode(code, verifier, meta),
  mintSession: (memberId, meta) => createSession(memberId, { ip: meta.ip, userAgent: meta.userAgent, authMethod: "desktop" }),
};

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function holdCookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}
function sendHtml(res: express.Response, status: number, html: string): void {
  res.status(status).type("html").send(html);
}

export function registerDesktopLoginRoutes(app: express.Express, deps: DesktopLoginDeps = defaultDesktopLoginDeps): void {
  const headers = (res: express.Response): void => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
  };
  //  [계속] 뒤 — 로그인돼 있으면 코드를 만들어 앱으로, 아니면 세 값을 쿠키에 쥐고 로그인 화면으로.
  const proceed = async (req: express.Request, res: express.Response, ask: DesktopLoginAsk, status: 303): Promise<void> => {
    const secure = deps.secure();
    const name = desktopLoginCookieName(secure);
    const who = await deps.whoIs(req);
    if (!who) {
      res.setHeader("Set-Cookie", holdCookie(name, askToCookie(ask), DESKTOP_LOGIN_COOKIE_TTL_S, secure));
      res.redirect(status, DESKTOP_LOGIN_RETURN);
      return;
    }
    res.setHeader("Set-Cookie", holdCookie(name, "", 0, secure));
    const code = await deps.issue(who.id, ask.challenge);
    res.redirect(status, loopbackUrl(ask, code));
  };

  app.get(DESKTOP_LOGIN_PATH, wrap(async (req, res) => {
    headers(res);
    if (deps.managed()) return sendHtml(res, 404, DESKTOP_LOGIN_NOT_HERE);
    //  AI 웹 칸에서는 이 입구를 열지 않는다 — 그 칸은 AI 가 [계속] 을 누를 수 있다(auth/ai-surface.ts).
    if (fromAiSurface(req.headers)) return sendHtml(res, 403, DESKTOP_LOGIN_AI_SURFACE);
    const q = req.query as Record<string, unknown>;
    const given = q.port !== undefined || q.challenge !== undefined || q.state !== undefined;
    const secure = deps.secure();
    const name = desktopLoginCookieName(secure);
    const ask = given ? parseDesktopLogin(str(q.port), str(q.challenge), str(q.state)) : askFromCookie(readCookie(req.headers.cookie, name));
    if (!ask || !documentNavigation(req.headers)) {
      if (!given) res.setHeader("Set-Cookie", holdCookie(name, "", 0, secure));
      return sendHtml(res, 400, DESKTOP_LOGIN_BAD);
    }
    //  주소에 값이 실려 왔든, [계속] 뒤 로그인하고 쿠키로 돌아왔든 — 언제나 사람의 [계속] 을 받는다(머리말 ⚠ 둘).
    res.setHeader("Content-Security-Policy", DESKTOP_LOGIN_CONFIRM_CSP);
    res.setHeader("X-Frame-Options", "DENY");
    //  [계속] 의 POST 가 진짜 Origin 을 싣게(no-referrer 면 Origin 이 null 이 된다) — 이 화면 주소의 값은 이 서버 안으로만 간다.
    res.setHeader("Referrer-Policy", "same-origin");
    return sendHtml(res, 200, desktopLoginConfirmPage(ask, await deps.whoIs(req)));
  }));

  app.post(DESKTOP_LOGIN_PATH, express.urlencoded({ extended: false, limit: "4kb" }), wrap(async (req, res) => {
    headers(res);
    if (deps.managed()) return sendHtml(res, 404, DESKTOP_LOGIN_NOT_HERE);
    if (fromAiSurface(req.headers)) return sendHtml(res, 403, DESKTOP_LOGIN_AI_SURFACE);
    const self = await deps.selfOrigin(req);
    if (!self || !confirmPostAllowed(req.headers, self)) return sendHtml(res, 403, DESKTOP_LOGIN_BAD);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ask = parseDesktopLogin(str(b.port), str(b.challenge), str(b.state));
    if (!ask) return sendHtml(res, 400, DESKTOP_LOGIN_BAD);
    await proceed(req, res, ask, 303);
  }));

  app.post(DESKTOP_EXCHANGE_PATH, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (deps.managed()) { res.status(404).json({ ok: false, error: "not_here" }); return; }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ip = req.ip ?? null;
    const r = await deps.exchange(String(b.code ?? ""), String(b.code_verifier ?? ""), { ip });
    if (!r) { res.status(400).json({ ok: false, error: "bad_code" }); return; }
    const s = await deps.mintSession(r.memberId, { ip, userAgent: (req.headers["user-agent"] as string) ?? null });
    const now = deps.now ? deps.now() : Date.now();
    res.json({ ok: true, session: s.sessionId, expires_at: s.expiresAt.toISOString(), expires_in: Math.max(0, Math.floor((s.expiresAt.getTime() - now) / 1000)) });
  }));
}
