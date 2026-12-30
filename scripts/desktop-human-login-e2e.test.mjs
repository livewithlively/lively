// #6238 G5 — 앱의 넘겨받기 한 판(desktop/main/browser-login.mjs browserLogin + gateway-login.mjs exchangeGatewayCode)을
//  **진짜 서버 라우트**(dist/auth/desktop-login.js registerDesktopLoginRoutes)에 붙여 끝까지 돈다. 사람 판정 · 코드 저장 · 세션만 메모리 대본이다.
//  브라우저는 이 시험이 흉내 낸다: 앱이 연 주소를 GET 하고, [계속] 을 같은 출처 POST 로 누르고, 303 이 가리키는 127.0.0.1 로 간다.
//
//  G5a ★ [계속] 을 누르기 전에는 앱의 기다림에 아무것도 오지 않는다(GET 만으로는 코드가 나가지 않는다)
//  G5b [계속] 뒤에 앱이 코드를 받고, 그 코드를 verifier 로 바꿔 그 서버의 웹 세션을 얻는다 · 탭에는 «로그인하는 중» 화면
//  G5c 남이 같은 코드를 다른 verifier 로 바꾸려 하면 서버가 거절한다(코드는 앱의 challenge 에 묶여 있다)
//  G5d 코드는 한 번만 쓰인다
//  ⚠ 서버 빌드(dist)가 필요하다 — 없으면 이 시험은 실패한다(run-tests 는 빌드 뒤에 돈다).
import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { loginTestServer } from "../desktop/testlib/login-server.mjs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import express from "express";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const S = await import(pathToFileURL(join(root, "dist/auth/desktop-login.js")).href);
const { browserLogin } = await import(pathToFileURL(join(root, "desktop/main/browser-login.mjs")).href);
const { exchangeGatewayCode, GATEWAY_LOGIN_PATH } = await import(pathToFileURL(join(root, "desktop/main/gateway-login.mjs")).href);

async function server() {
  const codes = new Map();   // code → { member, challenge, used }
  const minted = [];
  let origin = "";
  const deps = {
    managed: () => false,
    secure: () => false,
    selfOrigin: async () => origin,
    whoIs: async (req) => (/lively_sess=human/.test(String(req.headers.cookie || "")) ? { id: "alice", email: "alice@acme.test" } : null),
    issue: async (member, challenge) => { const c = randomBytes(32).toString("base64url"); codes.set(c, { member, challenge, used: false }); return c; },
    exchange: async (code, verifier) => {
      const row = codes.get(code);
      if (!row || row.used || row.challenge !== S.s256(verifier)) return null;
      row.used = true;
      return { memberId: row.member };
    },
    mintSession: async (m) => { minted.push(m); return { sessionId: "lvs_" + randomBytes(24).toString("base64url"), expiresAt: new Date(Date.now() + 3600_000) }; },
  };
  const app = express();
  app.use(express.json());
  S.registerDesktopLoginRoutes(app, deps);
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  origin = `http://127.0.0.1:${srv.address().port}`;
  return { origin, codes, minted, close: () => new Promise((r) => srv.close(() => r())) };
}

test("G5 앱 ↔ 회사 서버 한 판 — [계속] 뒤에만 코드가 앱으로 가고, 앱은 그 서버의 사람 세션을 얻는다", async () => {
  const gw = await server();
  const seen = { beforeContinue: null, tab: null, stolen: null, used: null };
  let tabDone = Promise.resolve();
  try {
    const r = await browserLogin({
      base: gw.origin, path: GATEWAY_LOGIN_PATH, createServer: loginTestServer, randomBytes, createHash, timeoutMs: 10_000,
      //  앱이 실제로 쓴 코드 · verifier 를 붙잡아 둔다(G5d — 같은 것으로 다시 바꿔 본다).
      exchange: ({ code, verifier }) => { seen.used = { code, verifier }; return exchangeGatewayCode({ gateway: gw.origin, code, verifier, fetchImpl: fetch }); },
      //  «브라우저» — 로그인된 사람의 탭(쿠키 lively_sess=human). 진짜 openExternal 처럼 곧장 돌아오고, 탭은 따로 흘러간다
      //   (앱은 탭에 줄 답을 코드를 바꾼 **뒤에** 쓴다 — 여기서 그 답을 기다리면 서로 기다린다).
      openUrl: (url) => { tabDone = (async () => {
        //  브라우저의 이동처럼 — node 의 fetch 는 sec-fetch-mode 를 cors 로 덮어쓴다(실측). 머리줄을 그대로 보낸다.
        const page = await new Promise((resolve, reject) => {
          const req = httpRequest(url, { method: "GET", headers: { cookie: "lively_sess=human", "sec-fetch-site": "none", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" } }, (res) => {
            let body = ""; res.setEncoding("utf8"); res.on("data", (c) => { body += c; }); res.on("end", () => resolve({ status: res.statusCode, body }));
          });
          req.on("error", reject); req.end();
        });
        assert.equal(page.status, 200, "[계속] 화면이 아니다");
        const html = page.body;
        seen.beforeContinue = gw.codes.size;   // G5a — 화면만 보였을 때 만들어진 코드 수
        const fields = Object.fromEntries([...html.matchAll(/name="(port|challenge|state)" value="([^"]+)"/g)].map((m) => [m[1], m[2]]));
        const go = await fetch(gw.origin + "/api/ui/desktop-login", {
          method: "POST", redirect: "manual", body: new URLSearchParams(fields).toString(),
          headers: { "content-type": "application/x-www-form-urlencoded", cookie: "lively_sess=human", origin: gw.origin, "sec-fetch-site": "same-origin" },
        });
        assert.equal(go.status, 303);
        const loop = go.headers.get("location");
        assert.match(loop, /^http:\/\/127\.0\.0\.1:\d{5}\/lively-login\?code=[A-Za-z0-9_-]{43}&state=/);
        //  G5c — 주소(코드 포함)를 본 남이 제 verifier 로 먼저 바꾸려 한다.
        const code = new URL(loop).searchParams.get("code");
        seen.stolen = await exchangeGatewayCode({ gateway: gw.origin, code, verifier: randomBytes(32).toString("base64url"), fetchImpl: fetch });
        const tab = await fetch(loop);
        seen.tab = { status: tab.status, body: await tab.text() };
      })(); },
    });
    await tabDone;
    assert.equal(seen.beforeContinue, 0, "★ [계속] 전에 코드가 만들어졌다");
    assert.equal(r.ok, true, JSON.stringify({ ...r, session: undefined }));
    assert.equal(r.session.name, "lively_sess");
    assert.match(r.session.value, /^lvs_/);
    assert.deepEqual(gw.minted, ["alice"]);
    assert.equal(seen.stolen.ok, false, "다른 verifier 로 코드를 바꿨다");
    assert.equal(seen.tab.status, 200);
    assert.match(seen.tab.body, /라이블리 앱에 로그인하는 중입니다/);
    //  G5d — 앱이 쓴 바로 그 코드 · verifier 로 다시 바꾸면 거절된다.
    const replay = await exchangeGatewayCode({ gateway: gw.origin, code: seen.used.code, verifier: seen.used.verifier, fetchImpl: fetch });
    assert.equal(replay.ok, false, "같은 코드로 세션을 또 받았다");
    assert.deepEqual(gw.minted, ["alice"], "코드가 두 번 쓰였다");
  } finally { await gw.close(); }
});
