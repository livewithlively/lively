// #6238 웹 쪽 — 데스크톱 앱 넘겨받기 도중의 로그인(web/lib/desktop-login-return.ts) · 토큰 로그인 앱의 안내(apps/builtin/passwords/ui/sync-plan.ts) ·
//  그 배선(web/main.ts · 암호 관리 앱의 ui/app.ts). 사양 엣지 표(스크래치 spec-6238.md) W1–W3 + 배선.
//   W1 표지 desktop_login=1 → true · =0 · 없음 · 다른 칸 → false
//   W2 회사 계정(OIDC) 로그인 뒤 돌아올 곳 — 표지를 잃지 않는다 · 로그인 화면의 해시는 싣지 않는다 · 표지 없으면 종전 그대로
//   W3 토큰 로그인 앱의 거절 — 다리 있으면 [계정으로 로그인] 안내 · 없으면 옛 안내([앱에서 열기]) · 다른 문구는 그대로
//   B1 ★ 배선 — 로그인을 마친 화면은 표지가 있으면 넘김 입구(고정 경로)로 돌아간다 · OIDC 단추가 그 표지를 싣는다
//   B2 ★ 배선 — 암호 관리 화면은 토큰 로그인 앱이고 다리가 있으면 [계정으로 로그인] 단추를 그린다
//   B3 서버 입구 경로 · 로그인 화면 주소가 웹과 서버에서 같다
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: Infinity })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);
const load = async (p) => { try { return await import(pathToFileURL(join(root, p)).href); } catch (e) { return { __err: String(e && e.message) }; } };

const R = await load("public/app/lib/desktop-login-return.js");
ok(typeof R.desktopLoginPending === "function" && typeof R.oidcReturnTo === "function", "W 전제 — 넘김 도중 로그인 판정 모듈이 빌드돼 있다", R.__err);
if (typeof R.desktopLoginPending === "function") {
  eq(R.desktopLoginPending("?desktop_login=1"), true, "W1 표지가 있으면 넘김 도중");
  eq(R.desktopLoginPending("?a=b&desktop_login=1"), true, "W1 다른 칸과 함께여도");
  eq(R.desktopLoginPending("?desktop_login=0"), false, "W1 값이 1 이 아니면 아니다");
  eq(R.desktopLoginPending(""), false, "W1 쿼리가 없으면 아니다");
  eq(R.desktopLoginPending("?desktop_login_x=1"), false, "W1 이름이 다르면 아니다");
  eq(R.oidcReturnTo("?desktop_login=1", "#/sessions"), "/ui/?desktop_login=1#/sessions", "W2 표지와 보던 화면을 함께");
  eq(R.oidcReturnTo("?desktop_login=1", "#/login"), "/ui/?desktop_login=1", "W2 로그인 화면의 해시는 싣지 않는다");
  eq(R.oidcReturnTo("", "#/sessions"), "/ui/#/sessions", "W2 표지가 없으면 종전 그대로");
  eq(R.oidcReturnTo("?x=1", ""), "/ui/", "W2 다른 쿼리는 싣지 않는다");
  eq(R.DESKTOP_LOGIN_RESUME, "/api/ui/desktop-login", "W 돌아갈 곳은 고정 경로");
}

const P = await loadAppModule("apps/builtin/passwords/ui/sync-plan.ts");
const gate = read("apps/builtin/passwords/server/gate.ts");
const human = /export const HUMAN_ONLY =\s*"([^"]+)"/.exec(gate)?.[1] ?? "";
const reg = /export const REGISTER_NEEDS_SESSION =\s*"([^"]+)"/.exec(gate)?.[1] ?? "";
ok(!!human && !!reg && typeof P.friendlyVaultError === "function", "W3 전제 — 서버 문구 둘 · 판정 모듈");
if (typeof P.friendlyVaultError === "function") {
  eq(P.friendlyVaultError(human, true), P.TOKEN_LOGIN_UPGRADE_HELP, "W3 다리 있음 + 사람 문 거절 → [계정으로 로그인] 안내");
  eq(P.friendlyVaultError(reg, true), P.TOKEN_LOGIN_UPGRADE_HELP, "W3 다리 있음 + 새 컴퓨터 등록 거절 → [계정으로 로그인] 안내");
  eq(P.friendlyVaultError(reg, false), P.TOKEN_LOGIN_HELP, "W3 다리 없음(구 앱) → 옛 안내");
  eq(P.friendlyVaultError(reg), P.TOKEN_LOGIN_HELP, "W3 인자를 안 주면 옛 안내");
  eq(P.friendlyVaultError("기기는 10대까지입니다", true), "기기는 10대까지입니다", "W3 다른 문구는 그대로");
  eq([P.isTokenLoginRefusal(human), P.isTokenLoginRefusal(reg), P.isTokenLoginRefusal("기기는 10대까지입니다")], [true, true, false], "W3 토큰 로그인 거절 판정");
  ok(/\[계정으로 로그인\]/.test(P.TOKEN_LOGIN_UPGRADE_HELP) && !/\[앱에서 열기\]/.test(P.TOKEN_LOGIN_UPGRADE_HELP), "W3 새 안내는 단추를 말한다");
}

const main = code(read("web/main.ts"));
const boot = /async function boot\(\) \{[\s\S]*?\n\}/.exec(main)?.[0] ?? "";
const meAt = boot.indexOf("if (!state.me || !state.me.userId)");
const markAt = boot.indexOf("if (desktopLoginPending(location.search)) { location.replace(apiUrl(DESKTOP_LOGIN_RESUME)); return; }");
ok(meAt > 0 && markAt > meAt, "B1 ★ 로그인을 마친 화면은 표지가 있으면 넘김 입구로 돌아간다(로그인 확인 뒤에만)", { meAt, markAt });
ok(/encodeURIComponent\(oidcReturnTo\(location\.search, location\.hash\)\)/.test(main), "B1 ★ 회사 계정 로그인 단추가 표지를 싣는다");

const pw = code(read("apps/builtin/passwords/ui/app.ts"));
const render = /export async function renderPasswords\([\s\S]*?\n\}/.exec(pw)?.[0] ?? "";
ok(/const bridge = loginBridge\(\);/.test(render) && /tokenOnly && bridge \? upgradeLoginButton\(bridge\) : null/.test(render), "B2 ★ 토큰 로그인 앱 + 다리 → [계정으로 로그인] 단추");
const lu = code(read("apps/builtin/passwords/ui/login-upgrade.ts"));
ok(/typeof l\.state === 'function' && typeof l\.upgrade === 'function' && typeof l\.cancel === 'function'/.test(lu), "B2 다리는 세 함수가 다 있을 때만 쓴다(구 앱이면 단추 없음)");

const srv = read("src/auth/desktop-login.ts");
ok(/DESKTOP_LOGIN_PATH = "\/api\/ui\/desktop-login"/.test(srv) && /DESKTOP_LOGIN_RETURN = "\/ui\/\?desktop_login=1#\/login"/.test(srv), "B3 서버 입구 · 로그인 화면 주소가 웹과 같다");
const app = read("desktop/main/gateway-login.mjs");
ok(/GATEWAY_LOGIN_PATH = "\/api\/ui\/desktop-login"/.test(app) && /GATEWAY_EXCHANGE_PATH = "\/api\/ui\/desktop-login\/exchange"/.test(app), "B3 앱이 여는 입구 · 교환 주소가 서버와 같다");

console.log(`\n${pass} 통과 · ${fail} 실패`);
if (fail) process.exit(1);
