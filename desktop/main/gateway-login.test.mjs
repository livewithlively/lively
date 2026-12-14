// 토큰으로 열린 앱 창을 사람 로그인으로(#6238) — 앱 쪽 갈림 · 교환 · 탐침 · 배선. 사양 엣지 표(스크래치 spec-6238.md) G1–G4 · G6.
//  G5(앱 ↔ 진짜 서버 라우트 한 판)는 서버 빌드가 필요해 scripts/desktop-human-login-e2e.test.mjs 에 있다.
//
//  G1 갈림 — 계정 서버 아래 주소(테넌트) · 계정 서버 자체 → account / 회사 서버 · «notapp.lvly.io»(점 없는 꼬리) → gateway /
//            주소 깨짐 → null / 계정 서버 주소를 못 읽음(null) → gateway(그때는 회사 서버 탐침이 «지원 안 함» 으로 멈춘다)
//  G2 교환 — 200 ok → 그 서버 주소의 lively_sess 세션 / 404 → not_here / 500 → network / 던짐 → network / 400 → bad_code /
//            세션 값에 «;» → bad / 코드 꼴 틀림 → bad_code(요청 0건)
//  G3 탐침 — desktop_login true → true / false · 칸 없음 → not_here / 500 · 던짐 → network
//  G4 browserLoginUrl — path 를 주면 그 입구, 안 주면 계정 서버의 /app/desktop-login
//  G6 배선 — 채널 셋(인자 없음) · preload 의 다리 · 창은 사람 로그인이면 토큰을 넣지 않는다 · 로그아웃은 그 세션도 지운다
//  G7 같은 사람 — 세션과 토큰의 userId 가 같을 때만 true · 다르거나 한쪽이 거부면 mismatch · 못 닿음/5xx 면 network
//  G8 묶음 — 토큰이 바뀌거나 주소가 바뀌면 어긋남 · 묶음이 없으면 어긋남 · 묶음에 토큰 자체는 없다
//  G9 배선(격리 리뷰 2026-12-14) — 묶음이 어긋나면 사람 로그인을 버린다 · 서버 세션도 끊는다 · 사람 로그인이 거부되면 토큰 판으로 ·
//     심기 전에 같은 사람인지 본다(회사 서버 · 계정 서버 둘 다)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

async function mod() {
  const m = await import("./gateway-login.mjs").catch(() => null);
  assert.ok(m, "gateway-login.mjs 가 없다 — 토큰으로 열린 창을 사람 로그인으로 바꿀 길이 없다");
  return m;
}
const CLOUD = "https://app.lvly.io";
const GW = "https://lively.acme.test";
const CODE = "C".repeat(43);

function fakeFetch(answer) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const a = typeof answer === "function" ? answer(url, init) : answer;
    if (a instanceof Error) throw a;
    return { status: a.status, text: async () => (typeof a.body === "string" ? a.body : JSON.stringify(a.body)) };
  };
  f.calls = calls;
  return f;
}

test("G1 사람 로그인을 받을 곳 — 매니지드(계정 서버 아래)는 account, 그 밖은 gateway", async () => {
  const { upgradeRoute } = await mod();
  assert.equal(upgradeRoute({ gatewayUrl: "https://lively-46e3.app.lvly.io", cloudUrl: CLOUD }), "account");
  assert.equal(upgradeRoute({ gatewayUrl: "https://app.lvly.io", cloudUrl: CLOUD }), "account");
  assert.equal(upgradeRoute({ gatewayUrl: GW, cloudUrl: CLOUD }), "gateway");
  assert.equal(upgradeRoute({ gatewayUrl: "https://notapp.lvly.io", cloudUrl: CLOUD }), "gateway", "꼬리만 같은 남의 주소를 계정 서버 아래로 봤다");
  assert.equal(upgradeRoute({ gatewayUrl: "https://app.lvly.io.evil.test", cloudUrl: CLOUD }), "gateway");
  assert.equal(upgradeRoute({ gatewayUrl: "http://10.0.0.5:8080", cloudUrl: CLOUD }), "gateway");
  assert.equal(upgradeRoute({ gatewayUrl: "not a url", cloudUrl: CLOUD }), null);
  assert.equal(upgradeRoute({ gatewayUrl: "", cloudUrl: CLOUD }), null);
  assert.equal(upgradeRoute({ gatewayUrl: "https://lively-46e3.app.lvly.io", cloudUrl: null }), "gateway");
});

test("G2 회사 서버 교환 — 성공이면 그 서버의 웹 세션, 실패는 사유별로 · 꼴이 틀린 코드는 보내지 않는다", async () => {
  const { exchangeGatewayCode, GATEWAY_SESSION_COOKIE } = await mod();
  const ok = fakeFetch({ status: 200, body: { ok: true, session: "lvs_" + "x".repeat(32), expires_in: 3600 } });
  const r = await exchangeGatewayCode({ gateway: GW + "/", code: CODE, verifier: "v".repeat(43), fetchImpl: ok });
  assert.deepEqual(r, { ok: true, session: { name: GATEWAY_SESSION_COOKIE, value: "lvs_" + "x".repeat(32), expiresIn: 3600 } });
  assert.equal(GATEWAY_SESSION_COOKIE, "lively_sess");
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].url, GW + "/api/ui/desktop-login/exchange");
  assert.equal(ok.calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(ok.calls[0].init.body), { code: CODE, code_verifier: "v".repeat(43) });

  const reason = async (answer) => (await exchangeGatewayCode({ gateway: GW, code: CODE, verifier: "v".repeat(43), fetchImpl: fakeFetch(answer) })).reason;
  assert.equal(await reason({ status: 404, body: { ok: false } }), "not_here");
  assert.equal(await reason({ status: 502, body: "<html>bad gateway</html>" }), "network");
  assert.equal(await reason(new Error("ECONNREFUSED")), "network");
  assert.equal(await reason({ status: 400, body: { ok: false, error: "bad_code" } }), "bad_code");
  assert.equal(await reason({ status: 200, body: { ok: true, session: "lvs_x;y=z" + "a".repeat(10) } }), "bad");
  assert.equal(await reason({ status: 200, body: { ok: true } }), "bad");

  const none = fakeFetch({ status: 200, body: { ok: true, session: "lvs_" + "x".repeat(32) } });
  assert.equal((await exchangeGatewayCode({ gateway: GW, code: "short", verifier: "v".repeat(43), fetchImpl: none })).reason, "bad_code");
  assert.equal(none.calls.length, 0, "꼴이 틀린 코드를 서버로 보냈다");
});

test("G3 탐침 — 그 회사 서버가 입구를 알 때만 true(브라우저를 열기 전에 본다)", async () => {
  const { probeGatewayLogin } = await mod();
  const yes = fakeFetch({ status: 200, body: { login_redirect_url: null, desktop_login: true } });
  assert.equal(await probeGatewayLogin({ gateway: GW, fetchImpl: yes }), true);
  assert.equal(yes.calls[0].url, GW + "/api/ui/auth-config");
  assert.equal(await probeGatewayLogin({ gateway: GW, fetchImpl: fakeFetch({ status: 200, body: { login_redirect_url: "https://app.lvly.io/login", desktop_login: false } }) }), "not_here");
  assert.equal(await probeGatewayLogin({ gateway: GW, fetchImpl: fakeFetch({ status: 200, body: { login_redirect_url: null } }) }), "not_here", "옛 서버(칸 없음)를 지원한다고 봤다");
  assert.equal(await probeGatewayLogin({ gateway: GW, fetchImpl: fakeFetch({ status: 404, body: "not found" }) }), "not_here");
  assert.equal(await probeGatewayLogin({ gateway: GW, fetchImpl: fakeFetch({ status: 503, body: "" }) }), "network");
  assert.equal(await probeGatewayLogin({ gateway: GW, fetchImpl: fakeFetch(new Error("offline")) }), "network");
});

test("G4 브라우저로 여는 주소 — path 를 주면 그 입구, 안 주면 계정 서버 입구", async () => {
  const { browserLoginUrl } = await import("./browser-login.mjs");
  const { GATEWAY_LOGIN_PATH } = await mod();
  const a = new URL(browserLoginUrl({ base: GW + "/", path: GATEWAY_LOGIN_PATH, port: 49152, challenge: "c".repeat(43), state: "s".repeat(24) }));
  assert.equal(a.origin + a.pathname, GW + "/api/ui/desktop-login");
  assert.deepEqual([a.searchParams.get("port"), a.searchParams.get("challenge"), a.searchParams.get("state")], ["49152", "c".repeat(43), "s".repeat(24)]);
  const b = new URL(browserLoginUrl({ base: CLOUD, port: 49152, challenge: "c".repeat(43), state: "s".repeat(24) }));
  assert.equal(b.pathname, "/app/desktop-login");
});

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

test("G6 배선 — 채널 셋은 인자 없는 고정 동작 · 사람 로그인 창엔 토큰을 넣지 않는다 · 로그아웃은 그 세션도 지운다", async () => {
  const { IPC_WEB } = await import("./ipc-contract.mjs");
  assert.equal(IPC_WEB.LOGIN_STATE, "lively-web:login-state");
  assert.equal(IPC_WEB.LOGIN_UPGRADE, "lively-web:login-upgrade");
  assert.equal(IPC_WEB.LOGIN_UPGRADE_CANCEL, "lively-web:login-upgrade-cancel");
  const pre = read("../preload/web.cjs");
  assert.match(pre, /state: \(\) => ipcRenderer\.invoke\("lively-web:login-state"\)/, "다리에 인자가 붙었다");
  assert.match(pre, /upgrade: \(\) => ipcRenderer\.invoke\("lively-web:login-upgrade"\)/);
  assert.match(pre, /cancel: \(\) => ipcRenderer\.invoke\("lively-web:login-upgrade-cancel"\)/);

  const main = code(read("./main.mjs"));
  //  세 채널 모두 게이트웨이 화면에서 온 것만 받는다.
  for (const ch of ["LOGIN_STATE", "LOGIN_UPGRADE", "LOGIN_UPGRADE_CANCEL"]) {
    const at = main.indexOf(`ipcMain.handle(IPC_WEB.${ch},`);
    assert.ok(at > 0, `${ch} 처리기가 없다`);
    assert.match(main.slice(at, at + 260), /fromGateway\(e\)/, `${ch} 가 출처를 보지 않는다`);
  }
  //  창을 실을 때와 preload 가 받는 값 — 회사 서버의 사람 로그인이 있으면 토큰을 넣지 않고, 옛 토큰을 지우게 한다.
  assert.match(main, /const token = selectedGatewayUrl \|\| state\.gatewaySession \? null : readTrim\(join\(LIVELY_DIR, "token"\)\);/);
  assert.match(main, /token: ok && !selectedGatewayUrl && !state\.gatewaySession \? readTrim/);
  assert.match(main, /accountMode: !!selectedGatewayUrl \|\| !!state\.gatewaySession,/);
  //  상태는 매번 쿠키로 다시 잰다(지운 세션이 남아 보이지 않게).
  assert.match(main, /next\.gatewaySession = await gatewaySessionPresent\(next\.gatewayUrl\);/);
  //  로그아웃 — 회사 서버의 세션도 지우고, 기다리던 판도 끊는다.
  const lo = main.slice(main.indexOf("ipcMain.handle(IPC_WEB.LOGOUT,"));
  assert.match(lo.slice(0, 900), /await dropGatewaySession\(\);/);
  assert.match(lo.slice(0, 900), /upgrading\?\.abort\(\);/);
  //  회사 서버 길은 브라우저를 열기 전에 탐침한다(옛 서버면 10분을 기다리지 않게).
  const up = main.slice(main.indexOf("async function upgradeLogin()"));
  assert.ok(up.indexOf("probeGatewayLogin(") > 0 && up.indexOf("probeGatewayLogin(") < up.indexOf("path: GATEWAY_LOGIN_PATH"), "탐침 전에 브라우저를 연다");
});

test("G7 같은 사람인가 — 세션과 토큰이 같은 userId 일 때만", async () => {
  const { sameMember } = await mod();
  const by = (ids) => fakeFetch((url, init) => {
    const h = init.headers || {};
    if (h.cookie) return ids.cookie instanceof Error ? ids.cookie : { status: ids.cookie[0], body: { userId: ids.cookie[1] } };
    return ids.bearer instanceof Error ? ids.bearer : { status: ids.bearer[0], body: { userId: ids.bearer[1] } };
  });
  const f = by({ cookie: [200, "alice"], bearer: [200, "alice"] });
  assert.equal(await sameMember({ gateway: GW, session: "lvs_" + "x".repeat(32), token: "lvk_tok", fetchImpl: f }), true);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every((c) => c.url === GW + "/api/ui/me"));
  assert.ok(f.calls.some((c) => c.init.headers.cookie === "lively_sess=lvs_" + "x".repeat(32)), "세션으로 묻지 않았다");
  assert.ok(f.calls.some((c) => c.init.headers.authorization === "Bearer lvk_tok"), "토큰으로 묻지 않았다");
  assert.equal(await sameMember({ gateway: GW, session: "lvs_" + "x".repeat(32), token: "t", fetchImpl: by({ cookie: [200, "alice"], bearer: [200, "bob"] }) }), "mismatch", "다른 사람인데 같다고 봤다");
  assert.equal(await sameMember({ gateway: GW, session: "lvs_" + "x".repeat(32), token: "t", fetchImpl: by({ cookie: [401, null], bearer: [200, "alice"] }) }), "mismatch");
  assert.equal(await sameMember({ gateway: GW, session: "lvs_" + "x".repeat(32), token: "t", fetchImpl: by({ cookie: [200, ""], bearer: [200, ""] }) }), "mismatch", "빈 id 끼리를 같다고 봤다");
  assert.equal(await sameMember({ gateway: GW, session: "lvs_" + "x".repeat(32), token: "t", fetchImpl: by({ cookie: [200, "alice"], bearer: new Error("offline") }) }), "network");
  assert.equal(await sameMember({ gateway: GW, session: "lvs_" + "x".repeat(32), token: "t", fetchImpl: by({ cookie: [503, null], bearer: [200, "alice"] }) }), "network");
});

test("G8 사람 로그인의 묶음 — 토큰이나 주소가 바뀌면 어긋난다 · 토큰 자체는 담지 않는다", async () => {
  const { sessionBind, bindMatches } = await mod();
  const { createHash } = await import("node:crypto");
  const a = sessionBind({ gateway: GW + "/", token: "lvk_alice", createHash });
  assert.equal(a.gateway, GW, "주소 끝의 / 를 가르지 않았다");
  assert.ok(!JSON.stringify(a).includes("lvk_alice"), "토큰을 그대로 담았다");
  assert.equal(bindMatches(a, sessionBind({ gateway: GW, token: "lvk_alice", createHash })), true);
  assert.equal(bindMatches(a, sessionBind({ gateway: GW, token: "lvk_bob", createHash })), false, "토큰이 바뀌었는데 앞사람의 사람 로그인을 썼다");
  assert.equal(bindMatches(a, sessionBind({ gateway: "https://other.acme.test", token: "lvk_alice", createHash })), false);
  assert.equal(bindMatches(null, a), false, "묶음이 없는 쿠키를 믿었다");
  assert.equal(bindMatches({ gateway: GW }, a), false);
  assert.equal(bindMatches(a, sessionBind({ gateway: GW, token: "", createHash })), false, "토큰이 없어졌는데 사람 로그인을 썼다");
});

test("G9 배선 — 묶음 어긋남 · 서버 세션 회수 · 거부 뒤 토큰 판 · 심기 전 같은 사람 확인", async () => {
  const main = code(read("./main.mjs"));
  const present = /async function gatewaySessionPresent\([\s\S]*?\n\}/.exec(main)?.[0] ?? "";
  assert.match(present, /if \(bindMatches\(readGatewayBind\(\), currentGatewayBind\(gatewayUrl\)\)\) return true;\s*await dropGatewaySession\(gatewayUrl, \{ waitRevoke: false \}\);\s*return false;/, "묶음이 어긋난 사람 로그인을 그대로 썼다(또는 상태 갱신이 서버 회수를 기다린다)");
  const plant = /async function plantGatewaySession\([\s\S]*?\n\}/.exec(main)?.[0] ?? "";
  assert.match(plant, /writeFileSync\(GATEWAY_SESSION_BIND_FILE, JSON\.stringify\(currentGatewayBind\(gatewayUrl\)\)/, "심을 때 토큰에 묶지 않았다");
  assert.ok(plant.indexOf("writeFileSync(GATEWAY_SESSION_BIND_FILE") < plant.indexOf("cookies.set("), "쿠키를 묶음보다 먼저 심는다(그 사이 refreshState 가 지운다)");
  const drop = /async function dropGatewaySession\([\s\S]*?\n\}/.exec(main)?.[0] ?? "";
  assert.ok(drop.indexOf("revokeGatewaySession(") > 0 && drop.indexOf("revokeGatewaySession(") < drop.indexOf("cookies.remove("), "쿠키를 지우기 전에 서버 세션을 끊지 않는다");
  assert.match(drop, /rmSync\(GATEWAY_SESSION_BIND_FILE/);
  const watch = /function watchTokenRejection\([\s\S]*?\n\}/.exec(main)?.[0] ?? "";
  assert.match(watch, /if \(!selectedGatewayUrl && state\.gatewaySession\) \{ void verifySessionAfter401\(gatewayUrl\); return; \}/, "사람 로그인 창의 거부를 보지 않는다");
  assert.match(main, /if \(token\) watchTokenRejection\(state\.gatewayUrl\);\s*else if \(!selectedGatewayUrl && state\.gatewaySession\) watchTokenRejection\(state\.gatewayUrl\);/, "사람 로그인 창에 거부 감시를 걸지 않는다");
  const ver = /async function verifySessionAfter401\([\s\S]*?\n\}/.exec(main)?.[0] ?? "";
  assert.ok(/if \(res\.status !== 401\) return;/.test(ver) && ver.indexOf("dropGatewaySession(") > ver.indexOf("res.status !== 401"), "확인 없이 401 하나로 사람 로그인을 버린다");
  const up = /async function upgradeLogin\(\)[\s\S]*?\n\}/.exec(main)?.[0] ?? "";
  assert.ok(up.indexOf("sameMember(") > 0 && up.indexOf("sameMember(") < up.indexOf("plantGatewaySession("), "같은 사람인지 보기 전에 심는다");
  assert.ok(up.indexOf("tokenEmail !== ") > 0 && up.indexOf("tokenEmail !== ") < up.indexOf("switchAccountSession("), "계정 서버 길에서 같은 사람인지 보기 전에 바꾼다");
});
