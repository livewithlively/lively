// 앱의 [브라우저에서 로그인] — 브라우저에 이미 된 로그인을 이 앱이 넘겨받는다 (#6004 · 원준 2026-12-10).
//
//  왜: 종전엔 앱이 기기 코드를 받아 창에 띄우고, 사람은 열린 브라우저의 승인 화면에서 그 코드를 견줘 본 뒤 [승인] 을 눌렀다.
//   그런데 앱을 처음 켜는 사람은 방금 그 브라우저에서 로그인해 앱을 내려받았다. 그 로그인을 그대로 넘겨받는다 —
//   «브라우저 탭이 하나 열렸다 닫히고, 앱에 워크스페이스가 열린다». 코드도 승인 단추도 없다.
//
//  어떻게(계정 서버 lvly-cloud control/src/appdl.ts GET /app/desktop-login 과 한 벌):
//   ① verifier(난수) · challenge = S256(verifier) · state(난수). 이 컴퓨터 127.0.0.1 의 빈 포트에서 기다린다.
//   ② 브라우저로 `<계정 서버>/app/desktop-login?port=&challenge=&state=` 를 연다.
//   ③ 계정 서버가 (로그인돼 있으면 곧장, 아니면 로그인 뒤에) challenge 에 묶인 한 번 쓰는 코드를 만들어
//      `http://127.0.0.1:<port>/lively-login?code=&state=` 로 보낸다.
//   ④ state 가 맞으면 코드와 verifier 로 계정 세션을 받는다(POST /app/v1/exchange — app-first.exchangeCode).
//      그 결과에 맞춰 탭에 «로그인했습니다» 또는 «로그인하지 못했습니다» 를 준다. 성공 화면은 탭을 스스로 닫는다
//      (앱이 연 탭은 기록이 하나뿐이라 브라우저가 스크립트의 닫기를 허락한다 — 로그인 화면을 거쳤으면 못 닫고 «닫아도 됩니다» 가 남는다).
//
//  ⚠ 코드는 verifier 없이 못 쓴다 — 브라우저 주소 기록에 남아도 앱 밖에서는 쓸모가 없다. verifier 는 이 모듈 밖으로 나가지 않는다.
//  ⚠ state 가 다른 요청은 받지 않는다(남이 이 포트로 보낸 코드로 다른 계정에 로그인되지 않게). 틀린 요청은 기다림을 끝내지도 않는다.
//  ⚠ Electron 을 모른다 — 서버 · 브라우저 열기 · 교환을 주입받는다(browser-login.test.mjs 가 진짜 HTTP 로 판정한다).

import { timingSafeEqual } from "node:crypto";
import { s256 } from "./device-login.mjs";

/** 계정 서버의 입구 — lvly-cloud appdl.ts DESKTOP_LOGIN_PATH 와 같은 값. */
export const BROWSER_LOGIN_PATH = "/app/desktop-login";
/** 앱이 기다리는 경로 — lvly-cloud appdl.ts LOOPBACK_PATH 와 같은 값. */
export const LOOPBACK_PATH = "/lively-login";
/** 기다리는 시간 — 브라우저가 로그인돼 있지 않아 비밀번호를 치는 시간까지. 넘으면 다시 누르게 한다. */
/** 계정 서버가 받는 가장 낮은 포트 — lvly-cloud control/src/appdl.ts DESKTOP_LOGIN_PORT_MIN 과 같은 값. */
export const EPHEMERAL_MIN = 32768;
export const BROWSER_LOGIN_WAIT_MS = 10 * 60 * 1000;

const CODE_RE = /^[A-Za-z0-9_-]{43}$/;

/** 이 판의 열쇠 셋 — verifier 는 교환에만, challenge · state 는 주소에 싣는다. */
export function loginKeys({ randomBytes, createHash }) {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: s256(verifier, createHash), state: randomBytes(18).toString("base64url") };
}

/** 브라우저로 여는 주소. path 는 입구 — 계정 서버(기본 BROWSER_LOGIN_PATH) 또는 회사 서버(gateway-login.mjs GATEWAY_LOGIN_PATH, #6238). */
export function browserLoginUrl({ base, port, challenge, state, path = BROWSER_LOGIN_PATH, acceptServer = false }) {
  const root = String(base || "").replace(/\/+$/, "");
  return `${root}${path}?${new URLSearchParams({ port: String(port), challenge, state, ...(acceptServer ? { server: "1" } : {}) })}`;
}

/**
 * **순수** — 계정 서버가 코드 대신 보낸 회사 서버의 주소(#6719). 받을 수 없는 꼴이면 null.
 *  웹 주소만 받고, 사람이 보는 이름과 실제로 가는 곳이 달라지는 꼴(`https://회사.com@다른곳`)은 받지 않는다. 주소 칸에 채우기만 하며,
 *  게이트웨이 주소로 맞는지는 [다음] 을 누를 때 gateway-input.gatewayAdvice 가 본다.
 */
export function handedServer(raw) {
  if (typeof raw !== "string" || !raw || raw.length > 500) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return null;
  return u.href.replace(/\/$/, "");
}

function sameText(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * **순수** — 이 포트로 들어온 요청 하나를 판정한다.
 *  답: `{ status, page, code }` — page 는 "bad"(우리 경로인데 받을 수 없다) 또는 null(우리 것이 아니다), code 는 받을 때만.
 *   acceptServer 면 코드 대신 온 회사 서버 주소도 받는다 — 그때는 code 가 null 이고 server 가 있다.
 *  Host 를 본다 — 다른 이름으로 이 포트에 닿는 요청(DNS 를 바꿔 치는 페이지)은 받지 않는다.
 */
export function judgeCallback({ method, url, host, port, state, acceptServer = false }) {
  if (method !== "GET") return { status: 405, page: null, code: null };
  let u;
  try { u = new URL(String(url || ""), "http://127.0.0.1"); } catch { return { status: 404, page: null, code: null }; }
  if (u.pathname !== LOOPBACK_PATH) return { status: 404, page: null, code: null };
  const h = String(host || "").toLowerCase();
  if (h !== `127.0.0.1:${port}` && h !== `localhost:${port}`) return { status: 400, page: "bad", code: null };
  const code = u.searchParams.get("code"), st = u.searchParams.get("state");
  if (!st || !sameText(st, state)) return { status: 400, page: "bad", code: null };
  const server = acceptServer && !code ? handedServer(u.searchParams.get("server")) : null;
  if (server) return { status: 200, page: null, code: null, server };
  if (!code || !CODE_RE.test(code)) return { status: 400, page: "bad", code: null };
  return { status: 200, page: null, code };
}

const PAGE_TEXT = {
  //  원준 2026-12-10 — 탭은 곧 닫히고 앱이 워크스페이스를 여는 중이다. 못 닫힌 탭에 남는 글도 이것이다.
  ok: ["Lively 앱에 로그인하는 중입니다", "이 탭은 닫아도 됩니다."],
  server: ["Lively 앱에서 이어서 진행하세요", "앱에 회사 라이블리 주소를 넣어 두었습니다. 앱에서 [다음]을 누르세요. 이 탭은 닫아도 됩니다."],
  bad: ["로그인하지 못했습니다", "Lively 앱에서 다시 시도하세요."],
};
/** 탭에 보일 화면 — 로그인이 됐으면 스스로 닫는다(회사 주소를 넘긴 탭은 할 일이 남아 닫지 않는다). 글은 고정이다(받은 값을 싣지 않는다). */
export function callbackPage(kind) {
  const [title, body] = PAGE_TEXT[kind] || PAGE_TEXT.bad;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>라이블리</title></head>`
    + `<body style="font-family:system-ui,-apple-system,sans-serif;max-width:440px;margin:96px auto;padding:0 24px;color:#1f2328;line-height:1.6">`
    + `<h1 style="font-size:20px;margin:0 0 8px">${title}</h1><p style="margin:0;color:#57606a">${body}</p>`
    + (kind === "ok" ? "<script>window.close()</script>" : "")
    + "</body></html>";
}
const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
};

/**
 * 이 컴퓨터의 빈 포트에서 기다린다.
 * @returns {Promise<{ok:true, port:number, next:(o:{signal?:AbortSignal, timeoutMs:number, setTimer?:Function, clearTimer?:Function})=>Promise<object>, close:()=>void} | {ok:false, error:string}>}
 *  next() 의 답: `{ ok:true, code, reply(kind) }` · `{ ok:true, code:null, server, reply(kind) }`(acceptServer 일 때만) · `{ ok:false, cancelled:true }` · `{ ok:false, timeout:true }`.
 *   reply 를 부를 때까지 브라우저는 답을 기다린다 — 교환 결과를 보고 «로그인했습니다» 인지 아닌지 말한다.
 */
export function openLoopback({ createServer, state, acceptServer = false }) {
  return new Promise((resolve) => {
    let port = 0, waiter = null, pending = null;
    const server = createServer((req, res) => {
      const j = judgeCallback({ method: req.method, url: req.url, host: req.headers.host, port, state, acceptServer });
      const got = j.code || j.server;
      //  state 가 맞고 꼴이 맞는 첫 코드 하나만 받는다. 그 코드가 교환에 실패하면 이 판은 끝난다 — state 를 아는 쪽(이 컴퓨터에서
      //  브라우저 실행 인자를 읽을 수 있는 프로그램)은 판을 끝낼 수 있지만, verifier 는 이 프로세스 밖으로 나가지 않으니 남의 세션을 얻지는 못한다.
      //  acceptServer 면 그쪽이 주소 칸에 엉뚱한 주소를 채울 수도 있다(#6719). 그래서 받은 주소로 저절로 연결하지 않고, 화면이 회사 주소가 맞는지 보라고 말한다.
      if (!got || pending || !waiter) {
        //  받을 수 없거나 · 이미 하나를 받았거나 · 아직 기다리지 않는다 — 기다림은 그대로 둔다.
        res.writeHead(got ? 409 : j.status, PAGE_HEADERS);
        res.end(j.page || got ? callbackPage("bad") : "");
        return;
      }
      let replied = false;
      pending = {
        code: j.code,
        reply(kind) {
          if (replied) return;
          replied = true;
          const page = kind === "ok" || kind === "server" ? kind : "bad";
          res.writeHead(page === "bad" ? 400 : 200, PAGE_HEADERS);
          res.end(callbackPage(page));
        },
      };
      const w = waiter; waiter = null;
      w({ ok: true, code: pending.code, reply: pending.reply, ...(j.server ? { server: j.server } : {}) });
    });
    server.on("error", (e) => { if (!port) resolve({ ok: false, error: String((e && e.message) || e) }); });
    server.listen(0, "127.0.0.1", () => {
      port = server.address().port;
      resolve({
        ok: true, port,
        next({ signal, timeoutMs, setTimer = setTimeout, clearTimer = clearTimeout }) {
          return new Promise((done) => {
            let tm = null;
            const finish = (r) => { if (tm) clearTimer(tm); signal?.removeEventListener?.("abort", onAbort); waiter = null; done(r); };
            const onAbort = () => finish({ ok: false, cancelled: true });
            if (signal?.aborted) return onAbort();
            signal?.addEventListener?.("abort", onAbort, { once: true });
            tm = setTimer(() => finish({ ok: false, timeout: true }), timeoutMs);
            waiter = (r) => finish(r);
          });
        },
        close() {
          try { pending?.reply("bad"); } catch { /* 이미 답했다 */ }
          try { server.close(); server.closeAllConnections?.(); } catch { /* 이미 닫혔다 */ }
        },
      });
    });
  });
}

const ERR = {
  timeout: "로그인을 기다리는 시간이 지났습니다. 다시 시도하세요.",
  network: "서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도하세요.",
  other: "로그인 정보를 받지 못했습니다. 다시 시도하세요.",
};

/**
 * 한 판 — 기다림 열기 → 브라우저 열기 → 코드 받기 → 교환 → 탭에 결과 → 닫기.
 *  · fallback:true — 이 컴퓨터에서 기다릴 수 없다(포트를 못 열었다). 부른 쪽이 종전 기기 코드 로그인으로 간다.
 *  · onUrl(url) — 연 주소(부른 쪽의 [브라우저 다시 열기] 가 같은 주소를 다시 연다 — 같은 판의 기다림이 그대로 받는다).
 *  · exchange({code, verifier}) — app-first.exchangeCode(계정 서버) · gateway-login.exchangeGatewayCode(회사 서버, #6238)의 답을 그대로 돌려준다.
 *  · path — 입구. 기본은 계정 서버의 /app/desktop-login, 회사 서버는 /api/ui/desktop-login(그쪽은 브라우저에서 [계속] 을 한 번 누른다).
 *  · acceptServer — 코드 대신 회사 서버의 주소를 받아도 된다(#6719). 회사 도메인이라 가입이 막힌 사람을 계정 서버가 그 회사 라이블리로 보낼 때다.
 *    받으면 로그인하지 않고 `{ ok:false, server }` 로 끝난다 — **그 주소로 저절로 연결하지 않는다**(부른 쪽이 주소 칸에 채우고 사람이 누른다).
 * @returns {Promise<{ok:true, session:object, account:object, workspaces:object[]} | {ok:false, fallback?:true, cancelled?:true, server?:string, error?:string}>}
 */
export async function browserLogin({ base, path = BROWSER_LOGIN_PATH, createServer, randomBytes, createHash, openUrl, exchange, signal, onUrl, acceptServer = false, timeoutMs = BROWSER_LOGIN_WAIT_MS, setTimer, clearTimer }) {
  const keys = loginKeys({ randomBytes, createHash });
  const lb = await openLoopback({ createServer, state: keys.state, acceptServer });
  if (!lb.ok) return { ok: false, fallback: true, error: lb.error };
  //  계정 서버는 OS 가 앱에 주는 범위의 포트로만 코드를 보낸다(lvly-cloud appdl.ts DESKTOP_LOGIN_PORT_MIN). 그 밖이면 기기 코드로.
  if (!(lb.port >= EPHEMERAL_MIN)) { lb.close(); return { ok: false, fallback: true, error: "port" }; }
  try {
    const url = browserLoginUrl({ base, path, port: lb.port, challenge: keys.challenge, state: keys.state, acceptServer });
    try { onUrl?.(url); } catch { /* 기록 못 해도 로그인은 계속한다 */ }
    //  기다림을 먼저 건다 — 이미 로그인된 브라우저는 openUrl 이 돌아오기 전에 코드를 보낼 수 있다(그때 기다림이 없으면 탭에 실패를 준다).
    const waiting = lb.next({ signal, timeoutMs, setTimer, clearTimer });
    try { await openUrl(url); } catch { /* 브라우저가 안 열렸다 — 창의 [브라우저 다시 열기] 가 남는다 */ }
    const got = await waiting;
    if (!got.ok) return got.cancelled ? { ok: false, cancelled: true } : { ok: false, error: ERR.timeout };
    if (got.server) { got.reply("server"); return { ok: false, server: got.server }; }
    let x;
    try { x = await exchange({ code: got.code, verifier: keys.verifier }); } catch { x = { ok: false, reason: "network" }; }
    got.reply(x && x.ok ? "ok" : "bad");
    if (x && x.ok) return x;
    //  사유도 돌려준다(#6238) — 회사 서버가 이 입구를 모르면(not_here) 부른 쪽이 «서버를 올려 달라» 고 말한다.
    return { ok: false, reason: (x && x.reason) || null, error: x && x.reason === "network" ? ERR.network : ERR.other };
  } finally { lb.close(); }
}
