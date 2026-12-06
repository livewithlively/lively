// 앱 첫 화면 (#5965) — 초대 확인 · 가입 · 로그인 · 최초 승인을 **이 앱 안에서** 한다.
//
//  종전(#5650): [라이블리 계정으로 로그인] → 브라우저가 열리고 → 거기서 로그인하고 기기 코드를 승인했다.
//   가입·초대 수락도 웹에서 끝났다. 그래서 «앱 없이도 시작» 할 수 있었고, 앱은 나중에 깔아도 되는 것이었다.
//  이제: 초대 확인부터 [승인하고 계속] 까지가 앱 화면이다. 웹은 설치 안내까지만 한다(계정 서버 lvly-cloud #5965).
//   서버는 승인 거래가 끝났을 때만 «앱 세션» 을 내주고, 그 세션이 있어야 새 멤버십의 워크스페이스가 열린다.
//
//  서버 계약(lvly-cloud control/src/appfirst.ts) — 전부 POST JSON, 실패는 { ok:false, reason, message }:
//   /app/v1/boot     { code_challenge }                         → { boot, expires_in, password_min, consent_url, … }
//   /app/v1/invite   { boot, invite, email? }                   → { next: email|login|signup, invite:{…} }
//   /app/v1/signup   { boot, invite, email, password, agree }   → { ticket, account }        (계정만 만든다)
//   /app/v1/login    { boot, email, password, invite? }         → { ticket, account }
//   /app/v1/forgot   { boot, email }                            → { sent, expires_minutes }
//   /app/v1/reset    { boot, t, password }                      → { ticket, account }
//   /app/v1/context  { boot, ticket, invite?, workspace_id? }   → { account, target, workspaces }
//   /app/v1/approve  { boot, verifier, ticket, invite?, workspace_id?, label } → { account_session, workspace }
//   /app/v1/decline  { boot, ticket }
//   /app/v1/grant    (앱 세션 쿠키) { workspace_id, include_admin?, boot?, ticket? } → { gateway_url, token, workspace }
//
//  ⚠ 비밀은 이 모듈 안(메인 프로세스 메모리)에만 있다 — 시작 세션(boot) · 그 비밀(verifier) · 본인 확인 표(ticket) ·
//   앱 세션 · 재설정 표 · 비밀번호. 화면(렌더러)으로 가는 것은 view() 뿐이고 거기엔 그중 아무것도 없다.
//  ⚠ 순수 모듈이다(fetch · 난수 · 시계 · 대기를 주입받는다) — 분기를 네트워크 없이 표로 시험한다(desktop-core.test.mjs AF).
//  ⚠ 승인(approve)이 성공하기 전에는 팀에도 이 컴퓨터에도 아무 권한이 없다. 취소(decline)는 아무것도 만들지 않는다.

import { parseInviteInput } from "./deep-link.mjs";
import { s256, normGateway } from "./device-login.mjs";

/** 앱 첫 화면이 그리는 화면 이름(렌더러의 scr-<이름>). «처음» 은 종전 시작 화면(start)이다. */
export const AF_SCREENS = ["invite", "signup", "login", "forgot", "sent", "reset", "approve", "prep", "blocked"];

/** 화면(렌더러)이 부를 수 있는 동작 — 허용 목록. 그 밖의 이름은 아무 일도 하지 않는다. */
export const AF_OPS = ["invite", "continue", "signup", "to-login", "login", "to-forgot", "forgot", "reset", "pick", "refresh", "approve", "decline", "switch-account", "back", "restart"];

export const GRANT_POLL_MS = 4000;
export const GRANT_WAIT_MS = 8 * 60 * 1000;   // 새 워크스페이스 준비는 보통 1~3분 — 그보다 넉넉히 기다리고, 넘으면 [다시 시도] 를 준다
export const GRANT_GLITCH_MAX = 5;            // 준비 중이 아닌 실패(끊김 · 5xx)를 연달아 이만큼 넘기면 멈춘다
/** 서버가 앱 세션의 수명을 말하지 않았을 때 쿠키에 줄 수명 — 수명 없는 쿠키는 앱을 끄면 사라져 «다시 켜서 이어 가기» 가 깨진다. */
export const SESSION_FALLBACK_S = 30 * 24 * 3600;
export const SESSION_MAX_S = 400 * 24 * 3600;  // 브라우저 엔진의 쿠키 수명 상한

/**
 * **순수** — 앱 세션 쿠키의 만료 시각(초). 언제나 유한하다(세션 쿠키로 심지 않는다).
 *  수명의 진짜 판정은 서버의 서명이 한다 — 여기 값은 «이 앱이 쿠키를 언제까지 들고 있나» 일 뿐이다.
 */
export function sessionCookieExpiry(expiresIn, nowMs) {
  const ttl = Number.isFinite(expiresIn) && expiresIn > 0 ? Math.min(Math.floor(expiresIn), SESSION_MAX_S) : SESSION_FALLBACK_S;
  return Math.floor(nowMs / 1000) + ttl;
}
const PASSWORD_MIN_DEFAULT = 8;
const NET = "서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도하세요.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v, max = 400) => (typeof v === "string" ? v.slice(0, max) : "");
/** 서버가 준 안내 주소 — http(s) 만. 상대 주소는 계정 서버 기준으로 푼다. 그 밖은 버린다(화면이 아무 주소나 열지 않게). */
function httpUrl(v, base) {
  if (typeof v !== "string" || !v) return null;
  try { const u = new URL(v, base); return u.protocol === "https:" || u.protocol === "http:" ? u.href : null; } catch { return null; }
}

/** 서버가 «처음부터 다시» 라고 답하는 사유 — 시작 세션이나 확인 표가 죽었다. 승인은 아직 일어나지 않았다. */
const SESSION_REASONS = ["boot_expired", "boot_mismatch", "ticket_expired"];
/** 초대가 막힌 사유(서버 judgeInvite) — 화면은 사유마다 다른 다음 걸음을 준다. */
const INVITE_REASONS = ["unknown", "used", "expired", "revoked", "declined", "already", "closed", "mismatch"];

const BLOCKS = {
  unknown: { title: "초대를 찾을 수 없습니다", message: "초대 링크나 코드를 다시 확인해 주세요.",
    hint: "초대가 있어야 새로 가입할 수 있습니다. 팀 관리자에게 초대를 요청하거나, 쓰던 계정이 있으면 로그인하세요.", actions: ["back", "to-login"] },
  expired: { title: "기한이 지난 초대입니다", message: "이 초대는 기한이 지났습니다.", hint: "초대한 분께 새 초대를 요청해 주세요.", actions: ["back", "to-login"] },
  revoked: { title: "취소된 초대입니다", message: "초대한 분이 이 초대를 취소했습니다.", hint: "초대한 분께 새 초대를 요청해 주세요.", actions: ["back", "to-login"] },
  declined: { title: "거절한 초대입니다", message: "이 초대는 이미 거절했습니다.", hint: "다시 합류하려면 초대한 분께 새 초대를 요청해 주세요.", actions: ["back", "to-login"] },
  used: { title: "이미 쓰인 초대입니다", message: "이 초대는 이미 쓰였습니다.", hint: "이 초대로 가입했다면 그 계정으로 로그인하세요.", actions: ["to-login", "back"] },
  already: { title: "이미 수락한 초대입니다", message: "이 초대는 이미 수락했습니다.", hint: "그 계정으로 로그인하면 팀이 열립니다.", actions: ["to-login", "back"] },
  closed: { title: "닫힌 워크스페이스입니다", message: "초대받은 워크스페이스가 닫혔습니다.", hint: "초대한 분께 확인해 주세요.", actions: ["back", "to-login"] },
  mismatch: { title: "다른 이메일로 온 초대입니다", message: "이 초대는 다른 이메일로 왔습니다.",
    hint: "초대받은 이메일의 계정으로 로그인하거나, 초대한 분께 지금 쓰는 이메일로 다시 초대해 달라고 요청하세요.", actions: ["switch-account", "back"] },
  session: { title: "시간이 지나 다시 확인이 필요합니다", message: "확인 시간이 지났습니다. 아직 승인되지 않았으니 다시 시작해 주세요.",
    hint: "초대는 그대로입니다.", actions: ["restart"] },
  stale: { title: "쓸 수 없는 재설정 링크입니다", message: "이 재설정 링크는 이미 쓰였거나 기한이 지났습니다.", hint: null, actions: ["to-forgot", "to-login"] },
  other: { title: "진행할 수 없습니다", message: "요청을 처리하지 못했습니다.", hint: null, actions: ["back"] },
};

/** **순수** — 막힌 사유 → 화면에 그릴 제목 · 문장 · 다음 걸음(동작 이름). 서버가 준 제목 · 문장이 있으면 그것을 쓴다. */
export function blockFor(reason, server) {
  const known = Object.prototype.hasOwnProperty.call(BLOCKS, reason);
  const t = known ? BLOCKS[reason] : BLOCKS.other;
  return {
    reason: known ? reason : "other",
    title: str(server && server.title, 120) || t.title,
    message: str(server && server.message, 600) || t.message,
    hint: t.hint, actions: [...t.actions],
  };
}

/**
 * 앱 첫 화면의 흐름 하나(앱 실행 한 번에 하나).
 * @param {{ base:string, fetchImpl:Function, randomBytes:Function, createHash:Function, sleep:(ms:number)=>Promise<void>, now?:()=>number, deviceName?:string }} deps
 */
export function createAppFirstFlow({ base, fetchImpl, randomBytes, createHash, sleep, now = Date.now, deviceName = "" }) {
  const root = String(base || "").replace(/\/+$/, "");
  const device = str(deviceName, 80);
  let busy = false;
  let gen = 0;   // clear() 마다 오른다 — 도는 중이던 동작 · 토큰 받기가 돌아왔을 때 세대가 다르면 그 결과를 버린다
  let s = blank();

  function blank() {
    return {
      boot: null, bootUntil: 0, verifier: null, caps: null,
      code: null, invite: null, next: null, email: "",
      ticket: null, ticketUntil: 0, account: null, target: null, workspaces: [], picked: null,
      resetToken: null, session: null, workspace: null, wantAdmin: false,
      block: null, notice: null, sent: null,
    };
  }
  /** 본인 확인(표 · 계정 · 승인 대상)을 버린다. 초대와 시작 세션은 남는다. */
  function forgetIdentity() {
    s.ticket = null; s.ticketUntil = 0; s.account = null; s.target = null; s.workspaces = []; s.picked = null; s.wantAdmin = false;
  }
  /** 시작 세션이 죽었다 — 그 세션에 묶인 표도 함께 죽는다. */
  function expire() { s.boot = null; s.bootUntil = 0; s.verifier = null; forgetIdentity(); }

  const stay = (screen, error) => ({ ok: false, screen, error });
  const go = (screen) => ({ ok: true, screen });
  const blocked = (reason, server) => { s.block = blockFor(reason, server); return { ok: false, screen: "blocked" }; };
  const bootLive = () => !!(s.boot && now() < s.bootUntil);
  const live = () => bootLive() && !!s.ticket && now() < s.ticketUntil;
  const sessionGone = () => { expire(); return blocked("session"); };
  const passwordMin = () => (s.caps && s.caps.passwordMin) || PASSWORD_MIN_DEFAULT;

  async function call(path, body, headers) {
    let res, text;
    try {
      res = await fetchImpl(root + path, {
        method: "POST", headers: { "content-type": "application/json", ...(headers || {}) }, body: JSON.stringify(body),
        ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(20_000) } : {}),
      });
      text = await res.text();
    } catch { return { status: 0, body: null }; }
    let json = null;
    try { json = JSON.parse(text); } catch { /* 비-JSON(프록시 오류 화면 등) */ }
    return { status: res.status, body: json && typeof json === "object" && !Array.isArray(json) ? json : null };
  }
  const okBody = (r) => r.status === 200 && r.body && r.body.ok === true;

  /** 서버의 실패 답 → 화면. 세션 만료 · 초대 막힘 · 낡은 재설정 링크는 «막힘» 화면으로, 나머지는 지금 화면에 한 줄로. */
  function failed(r, screen) {
    if (r.status === 0) return stay(screen, NET);
    if (!r.body) return stay(screen, `서버가 정상 응답하지 않습니다. (HTTP ${r.status})`);
    const reason = str(r.body.reason, 40);
    const message = str(r.body.message, 600) || "요청을 처리하지 못했습니다.";
    if (SESSION_REASONS.includes(reason)) return sessionGone();
    if (INVITE_REASONS.includes(reason)) { forgetIdentity(); return blocked(reason, { title: r.body.title, message }); }
    if (reason === "stale") { s.resetToken = null; return blocked("stale", { message }); }
    return stay(screen, message);
  }

  /** 임시 시작 세션 — 없거나 낡았으면 새로 받는다. 새 세션은 옛 확인 표를 못 쓰므로 본인 확인도 함께 버린다. */
  async function ensureBoot() {
    if (bootLive()) return { ok: true };
    const verifier = randomBytes(32).toString("base64url");
    const r = await call("/app/v1/boot", { code_challenge: s256(verifier, createHash) });
    if (r.status === 0) return { ok: false, error: NET };
    // 앱 창구를 모르는 계정 서버(옛 배포) — 부르는 쪽이 종전 길(브라우저 로그인 · 웹 초대 화면)로 넘긴다.
    if (r.status === 404 || r.status === 501 || !r.body) return { ok: false, unsupported: true, error: "이 서버는 앱 안 가입·로그인을 지원하지 않습니다." };
    if (!okBody(r) || typeof r.body.boot !== "string" || !r.body.boot)
      return { ok: false, error: str(r.body.message, 600) || `서버가 정상 응답하지 않습니다. (HTTP ${r.status})` };
    expire();
    s.verifier = verifier; s.boot = r.body.boot;
    //  서버보다 1분 먼저 낡았다고 본다 — 막 누른 [승인하고 계속] 이 가는 길에 만료되지 않게.
    s.bootUntil = now() + Math.max(60, (Number(r.body.expires_in) || 1800) - 60) * 1000;
    const min = Number(r.body.password_min);
    s.caps = {
      passwordMin: Number.isInteger(min) && min > 0 && min <= 128 ? min : PASSWORD_MIN_DEFAULT,
      consentUrl: httpUrl(r.body.consent_url, root), privacyUrl: httpUrl(r.body.privacy_url, root), termsUrl: httpUrl(r.body.terms_url, root),
      resetMail: r.body.reset_mail !== false, appFirst: r.body.app_first === true,
    };
    return { ok: true };
  }
  async function booted(screen) {
    const b = await ensureBoot();
    if (b.ok) return null;
    return b.unsupported ? { ok: false, unsupported: true, screen, error: b.error } : stay(screen, b.error);
  }

  async function checkInvite(screen, typedEmail) {
    const r = await call("/app/v1/invite", { boot: s.boot, invite: s.code, ...(typedEmail ? { email: typedEmail } : {}) });
    if (!okBody(r)) return failed(r, screen);
    const v = r.body.invite && typeof r.body.invite === "object" ? r.body.invite : {};
    s.invite = {
      kind: v.kind === "workspace" ? "workspace" : "account",
      email: str(v.email, 200), emailFixed: v.email_fixed === true,
      workspace: str(v.workspace && v.workspace.name, 120) || null,
      inviter: str(v.inviter, 120) || null, coAdmin: v.co_admin === true,
    };
    s.next = ["email", "login", "signup"].includes(r.body.next) ? r.body.next : "email";
    if (s.invite.email) s.email = s.invite.email;
    return go("invite");
  }

  /** 본인 확인이 됐다(가입 · 로그인 · 재설정) — 표를 쥐고 승인 화면에 그릴 것을 읽는다. */
  function identified(body, screen) {
    if (typeof body.ticket !== "string" || !body.ticket) return stay(screen, "서버 응답이 올바르지 않습니다. 다시 시도해 주세요.");
    s.ticket = body.ticket;
    s.ticketUntil = now() + Math.max(30, (Number(body.expires_in) || 900) - 30) * 1000;
    s.account = { email: str(body.account && body.account.email, 200), name: str(body.account && body.account.name, 120) || null };
    s.picked = null;
    return loadContext();
  }

  async function loadContext() {
    if (!live()) return sessionGone();
    const r = await call("/app/v1/context", { boot: s.boot, ticket: s.ticket, ...(s.code ? { invite: s.code } : {}), ...(s.picked ? { workspace_id: s.picked } : {}) });
    if (!okBody(r)) {
      const f = failed(r, "approve");
      if (f.screen === "approve") s.target = null;   // 못 읽었다 — 승인 단추를 잠그고 [다시 불러오기] 만 둔다
      return f;
    }
    if (r.body.account && typeof r.body.account === "object") s.account = { email: str(r.body.account.email, 200), name: str(r.body.account.name, 120) || null };
    s.workspaces = (Array.isArray(r.body.workspaces) ? r.body.workspaces : [])
      .filter((w) => w && typeof w === "object" && UUID.test(str(w.id, 64)))
      .map((w) => ({ id: w.id.toLowerCase(), name: str(w.name, 120), state: str(w.state, 40), role: str(w.role, 40), admin: w.admin === true }));
    const t = r.body.target && typeof r.body.target === "object" ? r.body.target : {};
    if (t.mode === "join") { s.target = { mode: "join", workspace: str(t.workspace && t.workspace.name, 120), inviter: str(t.inviter, 120) || null, coAdmin: t.co_admin === true }; s.picked = null; }
    else if (t.mode === "create") { s.target = { mode: "create", workspace: str(t.workspace && t.workspace.name, 120) }; s.picked = null; }
    else {
      const id = str(t.workspace_id, 64).toLowerCase();
      s.picked = s.workspaces.some((w) => w.id === id) ? id : null;
      s.target = { mode: "pick" };
    }
    return go("approve");
  }

  /** 관리자 기능까지 이 컴퓨터에 줄 수 있는 대상인가 — 새로 만드는 내 공간이거나, 내가 관리자인 공간을 골랐을 때만. */
  function canAdmin() {
    if (!s.target) return false;
    if (s.target.mode === "create") return true;
    if (s.target.mode === "pick") return !!s.picked && s.workspaces.some((w) => w.id === s.picked && w.admin);
    return false;
  }

  function passwordProblem(pw, pw2) {
    if (typeof pw !== "string" || pw.length < passwordMin()) return `비밀번호는 ${passwordMin()}자 이상이어야 합니다.`;
    if (pw !== pw2) return "비밀번호가 서로 다릅니다. 다시 입력해 주세요.";
    return null;
  }

  const OPS = {
    /** 초대 링크 · 코드 확인. 모양이 아니면 서버에 묻지 않는다. */
    async invite(a) {
      const code = parseInviteInput(typeof a.invite === "string" ? a.invite : "");
      if (!code) return stay("start", "초대 링크나 코드를 찾지 못했습니다. 초대 메일의 링크를 그대로 붙여 넣어 주세요.");
      const nb = await booted("start");
      if (nb) return nb.unsupported ? { ...nb, code } : nb;
      // 새 초대를 본다 — 앞서 확인한 계정 · 표는 그 초대의 것이 아니다.
      forgetIdentity();
      s.code = code; s.invite = null; s.next = null; s.email = ""; s.resetToken = null;
      return checkInvite("start");
    },
    /** 초대 확인 화면의 [계속] — 아이디가 될 주소를 아직 모르면 받아서 다시 확인하고, 가입이나 로그인으로 간다. */
    async continue(a) {
      if (!s.code || !s.invite) return go("start");
      if (!s.invite.emailFixed) {
        const typed = str(a.email, 200).trim();
        if (!typed) return stay("invite", "초대받은 이메일을 입력하세요.");
        const nb = await booted("invite");
        if (nb) return nb;
        const r = await checkInvite("invite", typed);
        if (!r.ok) return r;
        if (s.next === "email") return stay("invite", "이메일을 확인하지 못했습니다. 다시 입력해 주세요.");
      }
      return go(s.next === "login" ? "login" : "signup");
    },
    async signup(a) {
      if (!s.code || !s.invite) return go("start");
      if (a.agree !== true) return stay("signup", "개인정보 수집·이용에 동의하셔야 가입할 수 있습니다.");
      const problem = passwordProblem(a.password, a.password2);
      if (problem) return stay("signup", problem);
      const nb = await booted("signup");
      if (nb) return nb;
      const r = await call("/app/v1/signup", { boot: s.boot, invite: s.code, email: s.email, password: a.password, agree: true });
      return okBody(r) ? identified(r.body, "signup") : failed(r, "signup");
    },
    /**
     * 로그인 화면으로. 막힌 초대(없음 · 만료 · 취소 · 거절 · 닫힘 · 이미 쓰임)는 들고 가지 않는다 — 들고 가면 로그인이 같은 사유로
     *  다시 막혀 [로그인] ↔ 막힘 화면을 맴돈다(계정 서버는 로그인 때도 초대를 본다).
     *  하나만 예외다: **이미 수락한 팀 초대**. 그 팀의 구성원이 로그인하면 서버가 통과시키고 승인 화면이 그 팀을 가리킨다.
     */
    async "to-login"(_a, from) {
      const keep = from === "already" && !!s.code;
      if (!keep && (INVITE_REASONS.includes(from) || !s.invite)) { s.code = null; s.invite = null; s.next = null; }
      forgetIdentity();
      const nb = await booted("start");
      if (nb) return nb;
      return go("login");
    },
    async login(a) {
      const email = str(a.email, 200).trim();
      if (!email || typeof a.password !== "string" || !a.password) return stay("login", "이메일과 비밀번호를 입력하세요.");
      const nb = await booted("login");
      if (nb) return nb;
      s.email = email;
      const r = await call("/app/v1/login", { boot: s.boot, email, password: a.password, ...(s.code ? { invite: s.code } : {}) });
      return okBody(r) ? identified(r.body, "login") : failed(r, "login");
    },
    async "to-forgot"() { return go("forgot"); },
    async forgot(a) {
      const email = str(a.email, 200).trim();
      if (!email) return stay("forgot", "이메일을 입력하세요.");
      const nb = await booted("forgot");
      if (nb) return nb;
      const r = await call("/app/v1/forgot", { boot: s.boot, email });
      if (!okBody(r)) return failed(r, "forgot");
      s.email = email;
      const minutes = Number(r.body.expires_minutes);
      s.sent = { email, sent: r.body.sent !== false, minutes: Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 30 };
      return go("sent");
    },
    /** 새 비밀번호 — 재설정 표는 메일의 링크가 앱으로 넘겨 준 것(openReset)이다. 끝나면 본인 확인이 된 것으로 이어 간다. */
    async reset(a) {
      if (!s.resetToken) return blocked("stale");
      const problem = passwordProblem(a.password, a.password2);
      if (problem) return stay("reset", problem);
      const nb = await booted("reset");
      if (nb) return nb;
      const r = await call("/app/v1/reset", { boot: s.boot, t: s.resetToken, password: a.password });
      if (!okBody(r)) return failed(r, "reset");
      s.resetToken = null;
      return identified(r.body, "reset");
    },
    /** 열 워크스페이스 고르기 — 내 목록에 있는 것만. 초대나 새 공간이 정해진 승인에서는 고를 것이 없다. */
    async pick(a) {
      const id = str(a.workspace_id, 64).toLowerCase();
      if (!s.target || s.target.mode !== "pick" || !s.workspaces.some((w) => w.id === id)) return stay("approve", "고를 수 없는 워크스페이스입니다.");
      s.picked = id;
      return go("approve");
    },
    async refresh() { return loadContext(); },
    /** ★ 최초 승인 — 사람이 계정 · 팀 · 이 컴퓨터를 보고 [승인하고 계속] 을 눌렀다. 성공해야만 앱 세션이 생긴다. */
    async approve(a) {
      if (!live()) return sessionGone();
      if (!s.target) return stay("approve", "확인 정보를 다시 불러와 주세요.");
      if (s.target.mode === "pick" && !s.picked) return stay("approve", "열 워크스페이스를 골라 주세요.");
      const wantAdmin = a.include_admin === true && canAdmin();
      const r = await call("/app/v1/approve", {
        boot: s.boot, verifier: s.verifier, ticket: s.ticket, label: device,
        ...(s.code ? { invite: s.code } : {}), ...(s.target.mode === "pick" ? { workspace_id: s.picked } : {}),
      });
      if (!okBody(r)) return failed(r, "approve");
      const w = r.body.workspace && typeof r.body.workspace === "object" ? r.body.workspace : {};
      if (typeof r.body.account_session !== "string" || !r.body.account_session || !UUID.test(str(w.id, 64)))
        return stay("approve", "서버 응답이 올바르지 않습니다. 다시 시도해 주세요.");
      const cookie = str(r.body.session_cookie, 40);
      const ttl = Number(r.body.expires_in);
      s.session = { name: /^[A-Za-z0-9_]{1,40}$/.test(cookie) ? cookie : "lvly_sid", value: r.body.account_session, expiresIn: Number.isFinite(ttl) && ttl > 0 ? Math.floor(ttl) : 0 };
      s.workspace = { id: w.id.toLowerCase(), name: str(w.name, 120), state: str(w.state, 40), created: w.created === true, joined: w.joined === true };
      s.wantAdmin = wantAdmin;
      return { ok: true, screen: "prep", approved: true };
    },
    /** 승인하지 않음 — 팀에도 이 컴퓨터에도 아무것도 주지 않는다. 초대와 계정은 그대로라 다시 확인할 수 있다. */
    async decline() {
      if (bootLive() && s.ticket) await call("/app/v1/decline", { boot: s.boot, ticket: s.ticket });   // 기록만 — 실패해도 결과는 같다
      forgetIdentity(); s.session = null; s.workspace = null;
      s.notice = "승인하지 않았습니다. 팀과 이 컴퓨터에 아무 권한도 주지 않았습니다. 초대와 계정은 그대로라 다시 확인할 수 있습니다.";
      return go("start");
    },
    /** 계정이나 팀이 다르다 — 초대는 들고, 다른 계정으로 다시 로그인한다. */
    async "switch-account"() {
      forgetIdentity(); s.email = "";
      const nb = await booted("start");
      if (nb) return nb;
      return go("login");
    },
    async back() { const boot = { boot: s.boot, bootUntil: s.bootUntil, verifier: s.verifier, caps: s.caps }; s = { ...blank(), ...boot }; return go("start"); },
    /** 세션이 만료된 뒤 — 시작 세션을 새로 받고, 초대가 있으면 그 초대부터, 없으면 로그인부터 다시. */
    async restart() {
      const nb = await booted("start");
      if (nb) return nb;
      if (s.code) return checkInvite("start");
      return go("login");
    },
  };

  /** 화면의 동작 하나를 돈다. 결과: { ok, screen?, error?, unsupported?, approved? } — screen 이 없으면 화면을 바꾸지 않는다. */
  async function run(op, args) {
    if (!AF_OPS.includes(op) || !Object.prototype.hasOwnProperty.call(OPS, op)) return { ok: false, error: "알 수 없는 동작입니다." };
    if (busy) return { ok: false, busy: true, error: "이미 진행 중입니다." };
    busy = true;
    const from = s.block ? s.block.reason : null;   // 어느 막힘 화면에서 눌렀나 — 동작이 초대를 들고 갈지 정한다
    s.block = null; s.notice = null;
    const g = gen;
    try {
      const r = await OPS[op](args && typeof args === "object" ? args : {}, from);
      //  도는 사이에 계정을 놓았다(clear) — 이 동작이 새 상태에 써 넣은 것(표 · 계정 · 세션)을 지우고, 화면도 바꾸지 않는다.
      if (g !== gen) { s = blank(); return { ok: false, cancelled: true }; }
      return r;
    } finally { busy = false; }
  }

  /** 메일의 재설정 링크가 앱으로 왔다 — 새 비밀번호 화면으로. 표는 여기(메인)에만 둔다. */
  function openReset(token) {
    if (busy) return { ok: false, busy: true, error: "이미 진행 중입니다." };   // 도는 동작의 상태를 중간에 바꾸지 않는다 — 링크를 다시 누르면 된다
    if (typeof token !== "string" || !token) return blocked("stale");
    forgetIdentity(); s.block = null; s.notice = null;
    s.resetToken = token;
    return go("reset");
  }

  /**
   * 그 워크스페이스의 게이트웨이 주소와 멤버 토큰을 받는다(앱 세션 쿠키로). 준비 중이면 기다린다.
   *  o.session · o.workspaceId 를 주면 그것으로(앱을 다시 켠 뒤 이어 가기 — 표가 없으므로 관리자 기능은 싣지 않는다).
   *  기다리는 사이 계정을 놓으면(clear · o.cancelled) reason "cancelled" 로 멈춘다 — 받은 토큰을 돌려주지 않는다.
   * @returns {Promise<{ok:true, gateway:string, token:string, workspace:string, includeAdmin:boolean} | {ok:false, reason:string, error:string}>}
   */
  async function grant(o = {}) {
    const g = gen;
    const dead = () => g !== gen || (typeof o.cancelled === "function" && o.cancelled() === true);
    const CANCELLED = { ok: false, reason: "cancelled", error: "" };
    const ses = o.session || s.session;
    const wsId = str(o.workspaceId || (s.workspace && s.workspace.id), 64);
    if (!ses || !ses.value || !UUID.test(wsId)) return { ok: false, reason: "session", error: "앱에서 다시 로그인해 주세요." };
    const admin = (o.includeAdmin === undefined ? s.wantAdmin : o.includeAdmin === true) && !o.session && live();
    const deadline = now() + GRANT_WAIT_MS;
    let glitches = 0;
    for (;;) {
      const r = await call("/app/v1/grant",
        { workspace_id: wsId, ...(admin ? { include_admin: true, boot: s.boot, verifier: s.verifier, ticket: s.ticket } : {}) },
        { cookie: `${ses.name || "lvly_sid"}=${ses.value}` });
      if (dead()) return CANCELLED;
      if (okBody(r)) {
        const gateway = normGateway(str(r.body.gateway_url, 400));
        if (!/^https?:\/\/[^\s"'`;|&$()<>\\]+$/i.test(gateway) || typeof r.body.token !== "string" || !r.body.token)
          return { ok: false, reason: "bad", error: "서버 응답이 올바르지 않습니다. 다시 시도해 주세요." };
        return { ok: true, gateway, token: r.body.token, workspace: str(r.body.workspace, 120) || (s.workspace && s.workspace.name) || "", includeAdmin: r.body.include_admin === true };
      }
      const reason = str(r.body && r.body.reason, 40);
      const message = str(r.body && r.body.message, 600);
      if (r.status === 401) return { ok: false, reason: "session", error: message || "앱에서 다시 로그인해 주세요." };
      if (r.status === 403 || r.status === 404 || r.status === 410) return { ok: false, reason: "workspace", error: message || "그 워크스페이스를 열 수 없습니다." };
      if (r.status === 503 && reason === "error") return { ok: false, reason: "error", error: message || "워크스페이스에 문제가 있어 운영팀이 확인하고 있습니다." };
      const waiting = r.status === 503 && reason === "provisioning";
      if (waiting) glitches = 0;
      else if (++glitches > GRANT_GLITCH_MAX) return { ok: false, reason: "network", error: r.status === 0 ? NET : (message || `서버가 정상 응답하지 않습니다. (HTTP ${r.status})`) };
      if (now() >= deadline) return { ok: false, reason: "slow", error: "워크스페이스 준비가 예상보다 오래 걸립니다. 승인은 끝났으니 잠시 뒤 다시 시도해 주세요." };
      if (typeof o.onWait === "function") o.onWait(waiting ? "provisioning" : "retry");
      await sleep(GRANT_POLL_MS);
      if (dead()) return CANCELLED;
    }
  }

  /** 화면(렌더러)으로 보낼 것 — **비밀 없음**(시작 세션 · verifier · 표 · 앱 세션 · 재설정 표 · 비밀번호는 여기 없다). */
  function view() {
    return {
      caps: s.caps ? { ...s.caps } : null,
      code: s.code, invite: s.invite ? { ...s.invite } : null, next: s.next, email: s.email,
      account: s.account ? { ...s.account } : null,
      target: s.target ? { ...s.target } : null,
      workspaces: s.workspaces.map((w) => ({ ...w })), picked: s.picked, canAdmin: canAdmin(),
      device, hasReset: !!s.resetToken,
      block: s.block ? { ...s.block, actions: [...s.block.actions] } : null,
      notice: s.notice, sent: s.sent ? { ...s.sent } : null,
      approved: s.workspace ? { name: s.workspace.name, created: s.workspace.created, joined: s.workspace.joined } : null,
    };
  }

  return {
    run, view, grant, openReset,
    /** 메인만 — 방금 승인으로 받은 앱 세션({ name, value, expiresIn })과 워크스페이스. 화면으로 보내지 않는다. */
    session: () => (s.session ? { ...s.session } : null),
    workspace: () => (s.workspace ? { ...s.workspace } : null),
    account: () => (s.account ? { ...s.account } : null),
    clear() { gen++; s = blank(); },
  };
}

/**
 * **순수** — 앱을 다시 켰을 때 이어 갈 자리.
 *  앱에서 승인까지 마쳤는데(표식 + 앱 세션) 이 컴퓨터 설정은 아직이면 «준비 → 이 컴퓨터 설정» 부터 이어 간다.
 *  이미 설정했거나(ready · webOnly) · 진행 중인 화면이 있거나 · 세션이 없으면 아무것도 하지 않는다.
 */
/**
 * **순수** — 이어 가기 표식이 낡았나. 표식은 있는데 이 앱에 계정 세션이 없으면(로그아웃 · 세션 만료) 버린다 —
 *  남겨 두면 다음에 로그인한 **다른 계정**이 앞사람의 워크스페이스를 이어 가려다 막다른 화면에 선다.
 */
export function markIsStale({ mark, accountLoggedIn }) {
  return !!mark && !accountLoggedIn;
}

export function resumePlan({ mark, accountLoggedIn, ready, webOnly, hasLogin, screen }) {
  if (!mark || !UUID.test(str(mark.workspace_id, 64))) return null;
  if (!accountLoggedIn || ready || webOnly || hasLogin || screen) return null;
  return { workspaceId: mark.workspace_id.toLowerCase(), name: str(mark.name, 120) };
}

/** 표식 파일의 글 → { workspace_id, name } 또는 null. 손상된 파일은 «없음» 이다. */
export function parseMark(text) {
  try {
    const j = JSON.parse(String(text || ""));
    if (!j || typeof j !== "object" || !UUID.test(str(j.workspace_id, 64))) return null;
    return { workspace_id: j.workspace_id.toLowerCase(), name: str(j.name, 120) };
  } catch { return null; }
}
