// #6237 — 중앙 컴퓨터 로그인 자리의 주소 · 창 글(web/v2/central-login.ts 순수부).
//  새 세션이 중앙에서 열리려는데 중앙에 그 AI 로그인이 없으면, 창 → [중앙 컴퓨터에 로그인] → 새 탭의 가져오기(#/connect/_ai?login=&back=) →
//  «로그인을 마쳤어요» 창의 [확인](#6324). 주소가 틀리면 엉뚱한 탭으로 돌아가거나(가져오기 자신으로 맴돎) 로그인 칸이 안 펴진다.
// 실행: npm run build && node scripts/central-login.test.mjs
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
const eq = (got, want, name) => { assert.deepEqual(got, want, `${name} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); pass++; console.log(`ok  ${name}`); };

globalThis.window = globalThis;
globalThis.location = { href: "http://localhost/", hash: "", search: "", pathname: "/", origin: "http://localhost" };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const posted = [];
globalThis.postMessage = (m) => { posted.push(m); };
globalThis.document = { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }), addEventListener() {}, documentElement: {}, body: {} };
const C = await import(pathToFileURL(join(root, "public/app/v2/central-login.js")).href);

eq(C.centralLoginHref("claude", "#/p/7"), "#/connect/_ai?login=claude&back=%23%2Fp%2F7", "X1 AI 와 돌아올 주소를 싣는다");
eq(C.centralLoginHref("codex", "#/"), "#/connect/_ai?login=codex&back=%23%2F", "X1b 홈");
eq(C.centralLoginHref("claude", null), "#/connect/_ai?login=claude", "X2 돌아올 주소가 없으면 싣지 않는다");
for (const [bad, why] of [["https://evil.example/#/", "셸 주소가 아니다"], ["#/connect", "가져오기 자신(맴돈다)"], ["#/connect/_ai?login=claude", "가져오기 자신"], ["#/connect?take=slack", "가져오기 자신"], ["#/" + "x".repeat(600), "너무 길다"], ["", "빈 값"]]) {
  eq(C.centralLoginHref("claude", bad), "#/connect/_ai?login=claude", `X2b 돌아올 주소로 받지 않는다 — ${why}`);
}
eq(C.centralLoginHref("claude", "#/connector-x"), "#/connect/_ai?login=claude&back=%23%2Fconnector-x", "X2c ★ #/connect 로 «시작만» 하는 다른 주소는 받는다(경계)");

const read = (q) => C.readCentralLogin(new URLSearchParams(q));
eq(read("login=claude&back=%23%2Fp%2F7"), { ai: "claude", back: "#/p/7" }, "X3 읽기");
eq(read("login=codex"), { ai: "codex", back: null }, "X3b 돌아올 주소 없음");
for (const q of ["", "login=", "login=Claude", "login=..%2Fx", "login=" + "a".repeat(40), "take=slack"]) eq(read(q), null, `X3c AI 키 꼴이 아니면 null — «${q}»`);
eq(read("login=claude&back=%23%2Fconnect"), { ai: "claude", back: null }, "X3d 가져오기로 돌아가는 주소는 버린다");
eq(read("login=claude&back=javascript%3Aalert(1)"), { ai: "claude", back: null }, "X3e 셸 주소가 아닌 것은 버린다");
const href = C.centralLoginHref("claude", "#/p/7?tab=files");
eq(read(href.split("?").slice(1).join("?")), { ai: "claude", back: "#/p/7?tab=files" }, "X4 ★ 만든 주소를 그대로 읽으면 같은 값(돌아올 주소에 ? 가 있어도)");
const pcHref = C.centralLoginHref("claude", "#/p/7", "desktop-h5vvtbv");
eq(read(pcHref.split("?")[1]), { ai: "claude", back: "#/p/7", pc: "desktop-h5vvtbv" }, "X4b 선택한 컴퓨터와 AI가 링크에 남는다");
eq(read("login=claude&pc=%40central"), null, "X4c 잘못된 PC 주소가 중앙 로그인으로 이어지지 않는다");

eq(C.centralLoginCopy("Claude", null), {
  title: "중앙 컴퓨터에 Claude 로그인이 필요합니다",
  msg: "이 세션은 중앙 컴퓨터에서 열립니다. 중앙 컴퓨터에서 Claude를 쓰려면 Claude 계정을 한 번 연결해야 합니다.",
  line: "내 컴퓨터의 로그인은 그대로입니다. 로그인을 마치면 쓰던 글로 돌아옵니다.",
  login: "중앙 컴퓨터에 로그인",
  alt: null,
}, "X5 창 글 — 왜 · 무엇이 그대로인가 · 고를 것");
eq(C.centralLoginCopy("ChatGPT", "mac").alt, "🖥 mac 에서 열기", "X5b 그 AI 가 로그인된 내 컴퓨터가 있으면 그 단추");
//  (#6324) 로그인하러 가는 창은 «돌아오면 돼요»(사람이 돌아오는 길을 찾아야 하는 말) 대신 «마치면 돌아와요» 라고 말한다.
{
  //  #6707 — 내 컴퓨터의 격리 실행. 로그인은 라이블리에 한 번 하고(#6745), 이 컴퓨터에 해 둔 로그인으로 직접 실행하는 길도 내민다.
  const inside = C.centralLoginCopy("Claude", "이 컴퓨터에서 직접 실행", undefined, true);
  eq([/분리된 공간/.test(inside.msg), /함께 씁니다/.test(inside.msg), /그대로입니다/.test(inside.line), inside.login, inside.alt], [true, true, true, "로그인", "이 컴퓨터에서 직접 실행"], "X5c ★ 격리 실행의 로그인 안내");
  eq(C.centralLoginCopy("Claude", null, undefined, true).alt, null, "X5d 직접 실행할 수 없는 컴퓨터에서는 그 단추가 없다");
}
eq(C.centralLoginCopy("Claude", null, "사무실 모니터 PC"), {
  title: "사무실 모니터 PC에서 Claude 로그인이 필요합니다",
  msg: "사무실 모니터 PC에서 Claude에 로그인해주세요.",
  line: "쓰던 글은 여기에 그대로 남아 있습니다.",
  login: "가져오기에서 로그인",
  alt: null,
}, "X5c 그 컴퓨터의 로그인 창 글");
//  (#6324) 다 마쳤다는 창 — 가는 곳을 말한다(원준 2026-12-18 «홈 화면으로 돌아갑니다. 이렇게 바꿔»). 홈이면 «홈 화면», 그 밖은 «원래 화면».
eq(C.loginDoneCopy("Claude", { pc: "사무실 모니터 PC", back: "#/" }), { title: "사무실 모니터 PC에서 Claude 로그인을 마쳤습니다", msg: "홈 화면으로 돌아갑니다.", ok: "확인" }, "X7 그 컴퓨터 · 홈");
eq(C.loginDoneCopy("ChatGPT", { back: "#/" }).title, "중앙 컴퓨터에 ChatGPT 로그인을 마쳤습니다", "X7b 중앙");
eq(C.loginDoneCopy("Claude", { back: "#/p/7" }).msg, "원래 화면으로 돌아갑니다.", "X7c 프로젝트 · 설정 · 알림에서 온 로그인은 원래 화면");
for (const b of ["#/", "#", "", "/", "#/?from=x"]) eq(C.backPlace(b), "홈 화면", "X7d 홈 주소 " + JSON.stringify(b));
for (const b of ["#/p/7", "#/connect", "#/system/ai", null, undefined]) eq(C.backPlace(b), "원래 화면", "X7e 홈 아닌 주소 " + JSON.stringify(b));
for (const m of [C.loginDoneCopy("Claude", { back: "#/" }).msg, C.loginDoneCopy("Claude", { back: "#/p/7" }).msg]) eq(/보내 주세요|쓰던 글/.test(m), false, "X7f 마침 창은 다시 보내라고 시키지 않는다");
//  (#6324) ★ [시키기] 가 여는 로그인 탭은 «지금 탭에서 열었다» 고 셸에 적는다 — 마치면 주소(첫 홈 탭)가 아니라 쓰던 글이 있는 그 탭으로 돌아온다.
posted.length = 0;
C.openImportLogin("claude", "#/");
C.openImportLogin("claude", "#/", "desktop-h5vvtbv");
C.openCentralLogin("claude", "#/p/7", { why: "again" });
eq(posted.map((m) => [m.type, m.rememberSource === true]), [["lively:open-route", true], ["lively:open-route", true], ["lively:open-route", false]], "X8 ★ 시키기에서 연 로그인 탭만 돌아올 탭을 기억한다(중앙 · 그 컴퓨터 둘 다)");
eq(["Claude", "ChatGPT", "Gemini", "Cursor", "Grok"].map(C.aiObj), ["Claude를", "ChatGPT를", "Gemini를", "Cursor를", "Grok을"], "X6 AI 이름 + 을/를 — 이름을 낱말로 읽는다(그록 → 을)");

//  ── (#5999 · 2026-12-15) 필요할 때마다 같은 로그인 흐름 — 까닭 · 끝나는 날 · 이어서 연결할 앱 ──
eq(C.centralLoginHref("claude", null, { why: "soon", ends: "2026-12-20" }), "#/connect/_ai?login=claude&why=soon&ends=2026-12-20", "Y1 곧 끝남");
eq(C.centralLoginHref("codex", "#/p/7", { why: "app", app: "google" }), "#/connect/_ai?login=codex&why=app&app=google&back=%23%2Fp%2F7", "Y1b 앱 · 돌아올 화면");
eq(C.centralLoginHref("claude", null, { why: "zzz", ends: "내일", app: "../x" }), "#/connect/_ai?login=claude", "Y2 ★ 모르는 값은 싣지 않는다");
const full = C.centralLoginHref("claude", "#/p/7", { why: "ended", ends: "2026-12-12", app: "google" });
eq(read(full.split("?").slice(1).join("?")), { ai: "claude", back: "#/p/7", why: "ended", ends: "2026-12-12", app: "google" }, "Y3 ★ 만든 주소를 그대로 읽으면 같은 값");
eq(read("login=claude&why=hack&ends=2026-13-40&app=..%2Fx"), { ai: "claude", back: null }, "Y4 ★ 모르는 까닭 · 날짜 · 앱은 버리고 같은 흐름(까닭 없이)");
for (const w of ["app", "soon", "ended", "distill", "pc", "again"]) eq(read("login=codex&why=" + w).why, w, `Y5 까닭 ${w}`);
eq(read("login=claude&why=soon&ends=2026-12-20T03:00:00.000Z").ends.slice(0, 8), "2026-12-", "Y6 시각으로 와도 날짜로 읽는다");
eq([read("login=claude&ends=2026-02-30").ends, read("login=claude&ends=").ends], [undefined, undefined], "Y6b 없는 날짜 · 빈 값");
{
  const { readFileSync } = await import("node:fs");
  //  (#6657 원준 2026-12-21) 환경설정 [AI 계정] 은 가져오기로 보내지 않고 그 줄 아래에서 로그인을 끝낸다 — 세션과 자동 실행은 용도(purpose)로 가른다.
  const PANE = readFileSync(join(root, "web/v2/ai-account-pane.ts"), "utf8");
  assert.match(PANE, /startInlineAiLogin\(key, v, \{ restart: true, purpose: 'login', alive \}\)/); assert.match(PANE, /startInlineAiLogin\(key, v, \{ restart: true, purpose: 'headless', alive \}\)/);
  assert.match(readFileSync(join(root, "web/v2/me-modal.ts"), "utf8"), /mountAiAccountPane\(host, \{ tab \}\)/);
  pass++; console.log("ok  Y7 배선 — 환경설정 창의 로그인은 그 자리에서 끝낸다(세션 · 자동 실행 용도를 가른다)");
}

console.log(`\ncentral-login: ${pass}건 통과`);
