// 브라우저 서피스 (#1829 · browser-surface.mjs) — 판정 + **배선**.
//  실행: node desktop/main/browser-surface.test.mjs (러너가 desktop/**/*.test.mjs 를 자동 수집한다)
//
// 사양·엣지 표는 스크래치패드 spec.md — 이름의 A1·B4… 는 그 표의 행 번호다(행 하나도 안 빠지게).
//
// ⚠ 왜 배선까지 보나: 이 기능의 위험은 판정이 아니라 **순서와 강제**에 있고, 둘 다 순수 함수로는 안 잡힌다.
//   · webview 분기가 웹 UI 규칙보다 **뒤에** 오면 서피스가 첫 이동에서 통째로 시스템 브라우저로 튄다(기능 사망).
//   · will-attach-webview 가 없으면 `webviewTag: true` 한 줄이 XSS→RCE 승격 통로가 된다(보안 사고).
//  main.mjs 를 읽어서 잡는다 — desktop-core.test.mjs H3 과 같은 규율.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as surface from "./browser-surface.mjs";
import {
  BROWSER_SURFACE_VERSION, BROWSER_SURFACE_PARTITION, WEBVIEW_FORCED_PREFS, WEBVIEW_DROPPED_PREFS, OCCLUDED_WINDOW_SWITCH,
  DRM_HANDOFF_HOSTS, hostMatches, surfaceNavTarget, webviewAttachDecision,
  SURFACE_ALLOWED_PERMISSIONS, surfacePermissionAllowed,
  SURFACE_POPUP_LIMIT, SURFACE_POPUP_MIN_SIZE, SURFACE_OPEN_BURST, SURFACE_OPEN_BURST_MS, SURFACE_OPEN_PER_MINUTE,
  surfaceWindowOpenTarget, surfaceTabDisposition, surfaceTabRequest, surfacePopupWindowSpec, surfacePopupWebPreferences, surfaceOpenGate, createOpenLedger, surfacePopupTitle,
  focusKeepTargetOk, focusKeepRequest, createFocusKeeper, FOCUS_EMULATION_COMMAND,
  SURFACE_DIALOG_EVENT, SURFACE_DIALOG_CANCEL_EVENT, SURFACE_DIALOG_KINDS, SURFACE_DIALOG_MESSAGE_MAX, SURFACE_DIALOG_ANSWER_MAX,
  surfaceDialogInfo, surfaceDialogCallbackArgs, installDialogInterceptor, createDialogBroker,
} from "./browser-surface.mjs";
import { EventEmitter } from "node:events";
import { IPC_WEB } from "./ipc-contract.mjs";

let pass = 0;
const t = (n, fn) => { fn(); pass++; console.log(`ok  ${n}`); };
const MAIN = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
const PRELOAD = readFileSync(fileURLToPath(new URL("../preload/web.cjs", import.meta.url)), "utf8");
const WEBSURF = readFileSync(fileURLToPath(new URL("../../web/v2/browser-surface.ts", import.meta.url)), "utf8");

// ── A. 이동 판정 — 여긴 남의 사이트를 **보는 게 목적**이다(웹 UI 규칙과 정반대) ──────────────────
t("A1·A2·A3 임의 http(s) 는 allow — 그게 이 기능의 존재 이유다(유튜브 포함)", () => {
  assert.equal(surfaceNavTarget("https://github.com/"), "allow");            // A1 XFO deny 사이트
  assert.equal(surfaceNavTarget("http://localhost:3000/"), "allow");          // A2 사내·로컬
  assert.equal(surfaceNavTarget("https://www.youtube.com/watch?v=x"), "allow"); // A3
  // ★ 유튜브를 DRM 목록에 넣으면 멀쩡히 재생되는 걸 밖으로 쫓아낸다(실측: EME 미사용, readyState 4 로 재생).
  assert.ok(!hostMatches("www.youtube.com", DRM_HANDOFF_HOSTS), "유튜브가 DRM 핸드오프 목록에 있다");
});

t("A4·A5 Widevine 유료 스트리밍은 밖으로 — 안에서 열면 검은 화면만 보고 이유를 모른다", () => {
  assert.equal(surfaceNavTarget("https://www.netflix.com/kr/"), "external");  // A4
  assert.equal(surfaceNavTarget("https://open.spotify.com/"), "external");    // A5
  assert.equal(surfaceNavTarget("https://www.wavve.com/"), "external");
  assert.ok(DRM_HANDOFF_HOSTS.includes("netflix.com"), "목록의 근거 = 앱에 CDM 이 없다는 실측");
});

t("A6·A7·A8 스킴 — mailto/tel 은 OS 로, 그 외 비 http(s)·부재는 거부", () => {
  assert.equal(surfaceNavTarget("mailto:a@b.c"), "external");                 // A6
  assert.equal(surfaceNavTarget("tel:+8210"), "external");                    // A6
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "about:blank", "chrome://settings"])
    assert.equal(surfaceNavTarget(bad), "deny", String(bad));                 // A7
  for (const none of ["", null, undefined])
    assert.equal(surfaceNavTarget(none), "deny", String(none));               // A8 부재
});

// ── B. 호스트 경계 — 단순 접미 비교면 남의 도메인이 걸린다 ─────────────────────────────────
t("B1~B7 호스트 매칭이 **도메인 경계**를 지킨다", () => {
  assert.equal(hostMatches("netflix.com", ["netflix.com"]), true);             // B1
  assert.equal(hostMatches("www.netflix.com", ["netflix.com"]), true);         // B2
  assert.equal(hostMatches("netflix.com.", ["netflix.com"]), true);            // B3 루트 표기
  assert.equal(hostMatches("NETFLIX.com", ["netflix.com"]), true, "대소문자를 안 내린다");
  assert.equal(hostMatches("notnetflix.com", ["netflix.com"]), false);         // B4 ★ 접미 오탐
  assert.equal(hostMatches("netflix.com.evil.kr", ["netflix.com"]), false);    // B5 ★ 접두 오탐
  assert.equal(hostMatches("", ["netflix.com"]), false);                       // B6
  assert.equal(hostMatches("a.com", null), false);                             // B7 부재 인자
  assert.equal(hostMatches(null, ["a.com"]), false);
});

// ── C. UA — 스톡 Electron UA 를 그대로 둔다(#5023) ──────────────────────────────────────
//  UA 재작성이 Cloudflare Turnstile 600010 을 유발해 cleanUserAgent 를 폐지했다(browser-surface.mjs 「UA」 머리말).
//  «UA 를 고쳐 쓰지 않는다» 배선은 아래 F4 가 못박는다(setUserAgent 호출 부재).

// ── D. 부착 판정 ─────────────────────────────────────────────────────────────────────
t("D1~D4 열 수 없는 주소는 **붙이기 전에** 막는다 — 붙은 뒤 막으면 이유 없는 빈 화면이 남는다", () => {
  assert.deepEqual(webviewAttachDecision({ src: "https://github.com/" }), { allow: true, external: false });  // D1
  assert.deepEqual(webviewAttachDecision({ src: "https://netflix.com/" }), { allow: false, external: true }); // D2
  assert.deepEqual(webviewAttachDecision({ src: "javascript:1" }), { allow: false, external: false });        // D3
  for (const p of [{}, { src: "" }, { src: "about:blank" }, null, undefined])                                 // D4 부재
    assert.deepEqual(webviewAttachDecision(p), { allow: true, external: false }, JSON.stringify(p));
});

// ── E. 권한 ─────────────────────────────────────────────────────────────────────────
t("E1·E2 권한은 기본 전부 거부 — 남의 사이트가 카메라·마이크·위치를 조용히 얻으면 안 된다", () => {
  assert.deepEqual([...SURFACE_ALLOWED_PERMISSIONS], [], "허용 목록이 비어 있지 않다 — 넓힌 근거를 확인하라"); // E1
  for (const p of ["media", "geolocation", "notifications", "midi", "clipboard-read", "display-capture", "", null])
    assert.equal(surfacePermissionAllowed(p), false, String(p));               // E2
});

t("E3 강제 설정이 격리를 실제로 닫는다 + 중첩 서피스를 막는다", () => {
  for (const [k, v] of [["nodeIntegration", false], ["nodeIntegrationInSubFrames", false], ["contextIsolation", true],
    ["sandbox", true], ["webSecurity", true], ["allowRunningInsecureContent", false], ["webviewTag", false]])
    assert.equal(WEBVIEW_FORCED_PREFS[k], v, k);
  // ★ 새 창 여부는 페이지(webview 의 allowpopups 속성)가 아니라 메인 처리기가 정한다(#5025). 속성이 없으면 Electron 이
  //  window.open 을 처리기에 넘기기도 전에 null 로 끝낸다 — 구글 팝업 로그인이 «눌러도 반응 없음» 이던 원인.
  assert.equal(WEBVIEW_FORCED_PREFS.disablePopups, false, "★ 새 창이 처리기까지 안 온다 — 팝업 로그인이 반응 없이 죽는다");
  assert.ok(WEBVIEW_DROPPED_PREFS.includes("preload"), "★ preload 를 지우지 않으면 토큰 주입 preload 가 남의 사이트에서 돈다");
  assert.ok(Object.isFrozen(WEBVIEW_FORCED_PREFS), "얼지 않은 정책은 호출부가 조용히 고칠 수 있다");
  assert.match(BROWSER_SURFACE_PARTITION, /^persist:/, "세션이 안 남으면 로그인이 매번 풀린다");
  assert.ok(BROWSER_SURFACE_PARTITION.length > "persist:".length, "빈 파티션은 우리 토큰이 있는 기본 저장소다");
});

// ── F. 배선 — 이 기능의 진짜 위험 ────────────────────────────────────────────────────
t("F1·F2 ★ 서피스(webview 게스트 + 그 팝업 창)가 웹 UI 이동 규칙에 걸리면 안 된다 (분기가 먼저 + 조기 return)", () => {
  const hook = MAIN.indexOf('app.on("web-contents-created"');
  assert.ok(hook >= 0, "web-contents-created 훅이 없다");
  const seg = MAIN.slice(hook);
  const guest = seg.indexOf("if (isSurfaceContents(wc))");
  const webRule = seg.indexOf("openTargetFor(url, selectedGatewayUrl || state.gatewayUrl)");
  assert.ok(guest >= 0, "★ 서피스를 가르지 않는다 — 서피스·팝업이 첫 이동에서 시스템 브라우저로 튄다");
  assert.ok(webRule >= 0, "웹 UI 규칙이 사라졌다");
  assert.ok(guest < webRule, "★ F1 분기가 웹 UI 규칙보다 뒤에 있다 — 서피스가 죽는다");
  // ⚠ 분기 **블록 자체**의 끝을 본다. 분기~웹 UI 규칙 사이엔 부착 훅이 있고 거기에도 `return;` 이 있어서, 그 구간에서
  //  `return;` 을 찾으면 분기의 return 을 지워도 초록이었다(#5025 mutation 이 잡았다). 같은 들여쓰기의 닫는 괄호까지 자른다.
  const close = seg.indexOf("\n  }\n", guest);
  assert.ok(close > guest && close < webRule, "서피스 분기의 끝을 못 찾는다");
  const block = seg.slice(guest, close + 5);
  assert.match(block, /\n    return;\n  }\n$/, "★ F2 서피스 분기가 조기 return 하지 않는다 — 웹 UI 규칙까지 흘러 서피스가 죽는다");
  assert.match(block, /surfaceNavTarget\(url\)/, "서피스 이동에 서피스 규칙(정반대 규칙)을 안 쓴다");
});

t("F3·F4 ★ webviewTag 를 켠 자리마다 부착 훅이 격리를 강제한다", () => {
  assert.match(MAIN, /webviewTag: true/, "앱 창에 webviewTag 를 안 켰다 — 서피스를 만들 수 없다");
  const at = MAIN.indexOf('wc.on("will-attach-webview"');
  assert.ok(at >= 0, "★ F3 부착 훅이 없다 — webviewTag:true 한 줄이 XSS→RCE 승격 통로가 된다");
  // ⚠ 고정 길이로 자르지 않는다 — 훅이 자라면 뒤쪽 단언(특히 «없어야 한다» 단언)이 조용히 공허해진다(F7 의 교훈).
  //  훅 리스너가 닫히는 줄(`  });` — 훅과 같은 들여쓰기)까지 자른다.
  const close = MAIN.indexOf("\n  });\n", at);
  assert.ok(close > at, "부착 훅의 끝을 못 찾는다");
  const seg = MAIN.slice(at, close + 6);
  assert.match(seg, /webviewAttachDecision\(params\)/, "부착 허용 판정을 안 쓴다");
  assert.match(seg, /e\.preventDefault\(\)/, "거부해도 실제로 막지 않는다");
  assert.match(seg, /for \(const k of WEBVIEW_DROPPED_PREFS\) delete webPreferences\[k\]/, "★ F4 preload 를 지우지 않는다");
  assert.match(seg, /Object\.assign\(webPreferences, WEBVIEW_FORCED_PREFS\)/, "★ F4 격리 설정을 강제하지 않는다 — 페이지가 정하게 된다");
  // ★ 반드시 webPreferences 쪽이어야 한다 — params.partition 은 Electron 이 무시한다(실측 43.4.1:
  //  params 로 넣으면 게스트가 페이지가 적은 파티션에 붙어 UA·권한 핸들러가 전부 안 걸린다 = 격리 무력화).
  //  코드만 읽으면 둘 다 "파티션을 정하는 줄" 로 보여서 이 단언이 유일한 방어선이다.
  assert.match(seg, /webPreferences\.partition = BROWSER_SURFACE_PARTITION/, "★ F4 파티션을 강제하지 않는다 — 우리 토큰 저장소와 섞인다");
  assert.ok(!/params\.partition = /.test(seg), "★ params.partition 은 Electron 이 무시한다 — 격리된 줄 알고 안 된다");
  // ★ allowpopups 도 같은 함정이다 — Electron 은 이 훅 **전에** webPreferences.disablePopups 를 계산해 둔다
  //  (v43.3.0 guest-view-manager.ts makeWebPreferences). params 에 적는 줄은 막는 것처럼 보이지만 아무것도 안 한다.
  //  새 창은 WEBVIEW_FORCED_PREFS.disablePopups(=false · E3)로 처리기까지 오게 하고, 처리기(F9)가 정한다.
  assert.ok(!/params\.allowpopups\s*=/.test(seg), "★ params.allowpopups 는 Electron 이 무시한다 — 막은 줄 알고 안 된다");
  assert.ok(!/webPreferences\.disablePopups\s*=/.test(seg),
    "★ 강제 설정 뒤에 disablePopups 를 다시 덮어쓴다 — 새 창이 처리기에 안 와 팝업 로그인이 다시 죽는다");
  assert.ok(seg.indexOf("Object.assign(webPreferences, WEBVIEW_FORCED_PREFS)") > seg.indexOf("delete webPreferences[k]"),
    "강제 설정이 지우기보다 먼저다 — 지우기가 강제값을 지울 수 있다");
  assert.match(MAIN, /setPermissionRequestHandler\(\(_wc, permission, cb\) => cb\(surfacePermissionAllowed\(permission\)\)\)/, "권한 요청을 서피스 정책에 안 건다");
  assert.match(MAIN, /setPermissionCheckHandler\(\(_wc, permission\) => surfacePermissionAllowed\(permission\)\)/, "권한 조회를 서피스 정책에 안 건다");
  assert.ok(!/setUserAgent/.test(MAIN), "★ 서피스 세션은 스톡 Electron UA 를 그대로 둔다 — UA 재작성은 Cloudflare Turnstile 600010 을 유발한다 (#5023)");
});

t("F5 ★ 능력은 preload 가 자칭하지 않는다 — 메인이 출처를 보고 준 값을 그대로 전한다", () => {
  assert.match(MAIN, /browserSurface: ok \? \{ version: BROWSER_SURFACE_VERSION \} : null/,
    "★ 게이트웨이 출처가 아닐 때도 능력을 알려 주면 남의 사이트가 우리 앱 능력을 안다");
  assert.match(PRELOAD, /browserSurface: boot\.browserSurface \|\| null/,
    "★ preload 가 능력을 스스로 만들면 메인의 출처 판정이 무의미해진다");
  assert.ok(!/browserSurface:\s*\{/.test(PRELOAD), "preload 가 능력 객체를 직접 지어내고 있다");
  assert.equal(typeof BROWSER_SURFACE_VERSION, "number");
});

t("F6 웹은 **기능 감지**로 능력을 본다 — 플랫폼·UA 추측 금지", () => {
  assert.match(WEBSURF, /livelyDesktop/, "웹이 데스크톱 다리를 안 본다");
  assert.match(WEBSURF, /browserSurface/, "웹이 능력 키를 안 본다");
  assert.ok(!/navigator\.userAgent/.test(WEBSURF), "★ 웹이 UA 로 데스크톱을 추측한다 — 구 앱 + 새 웹 조합에서 어긋난다");
  assert.ok(!/livelyDesktop\.platform\s*===/.test(WEBSURF), "★ 플랫폼으로 능력을 추측한다");
  assert.match(WEBSURF, /'webview'/, "폴백만 있고 실제 서피스를 안 만든다");
});

t("F7 ★ 세션 곁칸 '웹' 도 능력이 있으면 서피스로 그린다 — 원래 신고가 난 자리다", () => {
  const pane = readFileSync(fileURLToPath(new URL("../../web/v2/panes-parts.ts", import.meta.url)), "utf8");
  const at = pane.indexOf("function webPart(");
  assert.ok(at >= 0, "웹 칸이 없다");
  // ⚠ 고정 길이로 자르지 않는다 — 그 함수는 자란다(#1819 로 세션 연동·⌘R 이 붙어 2200자를 넘겼고
  //  안내문 단언이 구간 밖으로 밀려나 거짓 실패했다). **다음 함수 선언 직전까지** 자른다.
  // ⚠ 뒤 함수를 **이름으로** 잡지도 않는다 — 그 이름이 바뀌면 앵커가 사라져 거짓 실패한다
  //  (실측: editorPart 가 viewerPart 로 개명되자 이 단언이 통째로 깨졌다, #1819). 구조로 잡는다.
  const rest = pane.slice(at + 1);
  const nextFn = rest.search(/\nfunction \w+\(/);
  const end = nextFn < 0 ? -1 : at + 1 + nextFn;
  assert.ok(end > at, "웹 칸 뒤에 함수가 없다 — 구간을 못 자른다");
  const seg = pane.slice(at, end);
  assert.match(seg, /hasBrowserSurface\(\)/, "★ 능력 감지를 안 한다 — 데스크톱에서도 iframe 이라 막힌 사이트가 그대로 막힌다");
  assert.match(seg, /el\('webview', \{ class: 'pn-webframe' \}\)/, "★ 능력이 있어도 webview 로 안 그린다");
  // src 는 프로퍼티 대입이 아니라 **속성**으로 — webview 는 부착 전 프로퍼티 대입이 안 먹는다
  //  ⚠ `frame.src` 형태만 보면 `(frame as any).src = u` 를 놓친다 — **어떤 형태의 `.src` 대입도** 잡는다.
  assert.ok(!/\.src\s*=[^=]/.test(seg), "★ .src 프로퍼티 대입 — webview 는 부착 전 대입이 안 먹는다");
  assert.match(seg, /frame\.setAttribute\('src', /, "속성으로 안 넣는다");
  // 데스크톱에선 "막혀서 빈 화면" 안내가 거짓말이 된다
  assert.match(seg, /live \? null : el\('p', \{ class: 'pn-web-note/, "★ 서피스에서도 '막혔다' 안내를 띄운다 — 거짓 안내다");
  // ★ #1819 가 들여온 reload() 는 iframe 전용이다 — webview 엔 contentWindow 가 없어 `?.` 가 조용히 빠지고
  //  그대로 return 된다. 즉 '다시 불러오기'가 **아무 일도 안 한다**(무동작은 오동작보다 찾기 어렵다).
  assert.match(seg, /if \(live\) \{ try \{ \(frame as any\)\.reload\(\); return; \}/, "★ reload 에 webview 분기가 없다");
});

// main.mjs 의 최상위 함수 하나를 잘라 온다 — 고정 길이가 아니라 **그 함수가 닫히는 줄(맨 앞 `}`)까지**(F7 의 교훈).
function fnBody(name) {
  const at = MAIN.indexOf(`\nfunction ${name}(`);
  assert.ok(at >= 0, `${name} 가 없다`);
  const end = MAIN.indexOf("\n}\n", at);
  assert.ok(end > at, `${name} 의 끝을 못 찾는다`);
  return MAIN.slice(at, end + 2);
}

t("F8 ★ 팝업 창도 서피스로 친다 — 세션으로 가른다(팝업은 getType 이 'window' 라 webview 판정만으론 웹 UI 규칙에 걸린다)", () => {
  const body = fnBody("isSurfaceContents");
  assert.match(body, /wc\.getType\(\) === "webview"\) return true/, "게스트를 서피스로 안 친다");
  assert.match(body, /wc\.session === browserSurfaceSession\(\)/,
    "★ 팝업을 세션으로 안 가른다 — 구글 로그인 창이 웹 UI 규칙에 걸려 첫 이동에서 시스템 브라우저로 튄다");
  // 세션이 없으면 서피스도 없다 — 웹 UI 창이 생길 때마다 서피스 세션(확장 재로드 포함)을 깨우면 안 된다
  assert.match(body, /surfaceSessionReady && wc\.session === browserSurfaceSession\(\)/, "★ 웹 UI 창마다 서피스 세션을 깨운다");
});

t("F9 ★ 서피스의 새 창 처리기 — 판정 표 → 팝업 차단 대신 문(포커스·빈도) → popup 이면 우리가 짓는 창(opener 유지)", () => {
  const hook = MAIN.indexOf('app.on("web-contents-created"');
  const seg = MAIN.slice(hook);
  const at = seg.indexOf("if (isSurfaceContents(wc))");
  const branch = seg.slice(at, seg.indexOf("\n  }\n", at) + 5);   // 분기 블록만(F2 와 같은 자르기)
  assert.match(branch, /setWindowOpenHandler\(\(\{ url, disposition, features \}\) =>/,
    "★ disposition·features 를 안 받는다 — 스크립트 팝업과 Shift+클릭·탭을 못 가른다");
  assert.match(branch, /surfaceWindowOpenTarget\(\{ url, disposition, features, openPopups: surfacePopups\.size, tabs: !!tabHost \}\)/,
    "★ 판정 표를 안 쓰거나 **우리가 지은** 팝업 수 · 새 탭을 받는 화면(#6305)을 안 넘긴다");
  const deny = branch.indexOf('if (t === "deny") return { action: "deny" };');
  const gate = branch.indexOf('if (!surfaceLedger.check(wc, { hostFocused: surfaceHostFocused(wc), now: Date.now() })) return { action: "deny" };');
  const popup = branch.indexOf('if (t === "popup")');
  const ext = branch.indexOf("shell.openExternal(url);\n      return");
  assert.ok(gate >= 0, "★ 문(주인 창 포커스·빈도 — 탭 가족 장부)이 없다 — 광고 페이지가 창·시스템 브라우저 탭을 쏟는다");
  assert.ok(deny >= 0 && deny < gate, "거부할 것까지 빈도 기록을 먹는다");
  assert.ok(popup > gate && ext > gate, "★ 문보다 먼저 연다 — 문이 아무것도 안 막는다");
  assert.match(fnBody("surfaceHostFocused"), /return !!owner && owner\.isFocused\(\);/, "★ 주인 창 포커스를 안 본다");
  assert.match(MAIN, /\nconst surfaceLedger = createOpenLedger\(\);\n/, "장부가 하나가 아니다 — 가족 기록이 갈린다");
  const ret = branch.slice(popup, ext);
  assert.match(ret, /action: "allow"/, "★ 팝업을 앱 안 창으로 안 연다 — opener 가 끊겨 팝업 로그인이 결과를 못 돌려받는다");
  assert.match(ret, /overrideBrowserWindowOptions: \{ webPreferences: surfacePopupWebPreferences\(\) \}/,
    "★ 팝업 webContents 격리를 메인이 안 정한다 — 페이지 기능 문자열이 정하게 된다");
  assert.match(ret, /createWindow: \(options\) => createSurfacePopup\(wc, url, options\)/,
    "★ 창을 Electron 기본(페이지 기능 문자열 섞기)으로 짓는다 — 닫기 없는 모달·숨은 창이 가능하다");
});

t("F10 ★ 팝업 창은 우리가 짓는다 — spec·주인·격리·webContents 만 · 가족 입양 · 지은 뒤 이동·닫기 거부 막기 · 출처 제목", () => {
  const body = fnBody("createSurfacePopup");
  // new BrowserWindow 에 들어가는 건 정확히 넷 — 그 사이에 다른 키(modal·alwaysOnTop…)를 끼우면 빨간불
  assert.match(body, /new BrowserWindow\(\{\n    \.\.\.surfacePopupWindowSpec\(options, area\),\n    \.\.\.\(owner \? \{ parent: owner \} : \{\}\),\n    webPreferences: surfacePopupWebPreferences\(\),\n    \.\.\.\(guest \? \{ webContents: guest \} : \{\}\),\n  \}\);/,
    "★ 창 설정이 spec·주인·격리·webContents 말고 다른 것을 받는다 · 또는 guest 가 있을 때 webPreferences 를 빼서 격리가 Electron 기본값으로 덮인다");
  assert.match(body, /const owner = surfaceOwnerWindow\(opener\)/, "주인 창을 안 찾는다");
  assert.match(body, /screen\.getDisplayMatching\(owner\.getBounds\(\)\)/, "주인 창이 있는 화면의 작업 영역을 안 쓴다");
  assert.match(body, /surfacePopups\.add\(win\)/, "★ 지은 창을 안 센다 — 상한이 무력");
  const closed = body.slice(body.search(/win\.(?:once|on)\("closed"/), body.indexOf('win.webContents.on("content-bounds-updated"'));
  assert.match(closed, /surfacePopups\.delete\(win\)/, "★ 닫힌 창을 안 뺀다 — 상한이 영영 찬다");
  assert.match(body, /win\.on\("close", \(\) => \{ wasFocusedOnClose = win\.isFocused\(\); \}\)/,
    "팝업이 화면에서 사라지기 전에 초점을 받았는지 기억한다");
  assert.match(closed, /if \(!wasFocusedOnClose\) return/, "뒤에 있던 창을 닫을 때 본창을 다시 띄우지 않는다");
  assert.match(closed, /if \(!quitting\) restoreSurfacePopupOwner\(owner, BrowserWindow\.getFocusedWindow\(\)\)/,
    "닫는 중에 앱이 종료되거나 다른 창을 선택하는 경우를 확인한다");
  assert.match(body, /surfaceLedger\.adopt\(win\.webContents, opener\)/, "★ 팝업을 opener 가족으로 안 넣는다 — 팝업 사슬이 빈도 상한을 피한다");
  assert.match(body, /win\.webContents\.on\("content-bounds-updated", \(e\) => e\.preventDefault\(\)\)/,
    "★ 지은 뒤 페이지가 창을 옮기고 키운다(moveTo·resizeTo) — 화면 밖·1×1 창");
  assert.match(body, /win\.webContents\.on\("will-prevent-unload", \(e\) => e\.preventDefault\(\)\)/,
    "★ 페이지가 beforeunload 로 닫기를 막는다 — 닫히지 않는 창 · 앱 종료·업데이트까지 막힌다");
  assert.match(body, /retitle\(url, ""\);/, "만들자마자 출처를 안 보인다 — 첫 제목 전엔 앱 이름만 보인다");
  assert.match(body, /win\.setTitle\(surfacePopupTitle\(u, t\)\)/, "제목을 출처 판정(surfacePopupTitle)으로 안 짓는다");
  assert.ok(!/opener\.getURL\(\)/.test(body), "★ 빈 창 제목에 opener(최상위 페이지) 출처를 빌린다 — 남의 iframe 이 연 빈 창이 그 페이지 이름을 단다");
  assert.match(body, /win\.on\("page-title-updated", \(e, title\) => \{ e\.preventDefault\(\); retitle\(win\.webContents\.getURL\(\), title\); \}\)/,
    "★ 제목에 실제 출처를 안 붙인다 — 주소줄 없는 창에서 남의 페이지가 어디인지 안 보인다");
  assert.match(body, /win\.webContents\.on\("did-navigate", \(_e, navUrl\) => retitle\(navUrl, win\.webContents\.getTitle\(\)\)\)/,
    "다른 호스트로 넘어가도 제목이 옛 호스트를 말한다");
  assert.match(body, /if \(!guest\) void win\.loadURL\(url\)/, "opener 없이 지은 창이 빈 창으로 남는다(또는 opener 창을 다시 싣는다)");
  assert.match(body, /return win\.webContents;/, "Electron 이 넘긴 webContents 를 안 돌려준다");
  const owner = fnBody("surfaceOwnerWindow");
  assert.match(owner, /BrowserWindow\.fromWebContents\(wc\.hostWebContents \|\| wc\)/, "게스트의 앱 창에서 주인을 안 찾는다");
});

t("F12 ★ 서피스 이동의 «밖으로 넘기기»(mailto·DRM)도 같은 장부 문을 지난다", () => {
  const hook = MAIN.indexOf('app.on("web-contents-created"');
  const seg = MAIN.slice(hook);
  const at = seg.indexOf("if (isSurfaceContents(wc))");
  const branch = seg.slice(at, seg.indexOf("\n  }\n", at) + 5);
  const nav = branch.slice(branch.indexOf('wc.on("will-navigate"'));
  assert.match(nav, /if \(t === "external" && surfaceLedger\.check\(wc, \{ hostFocused: surfaceHostFocused\(wc\), now: Date\.now\(\) \}\)\) shell\.openExternal\(url\);/,
    "★ location 을 돌려 대는 페이지가 시스템 앱·브라우저를 쏟는다(문 없는 밖으로 넘기기)");
  assert.match(nav, /e\.preventDefault\(\);/, "밖으로 넘기지 않을 때도 이동을 막아야 한다");
});

t("F11 팝업 수 = 우리가 지은 창의 집합 — 페이지가 정하는 값(show 등)으로 세지 않는다", () => {
  assert.match(MAIN, /\nconst surfacePopups = new Set\(\);\n/, "지은 창 집합이 없다");
  assert.ok(!/isVisible\(\)/.test(fnBody("createSurfacePopup")) && !/function openSurfacePopups/.test(MAIN),
    "★ 보임 여부로 센다 — show=no 로 연 숨은 창이 상한을 피한다");
});

// ── G. 가려진 창(다른 데스크톱 공간 · 전체 화면 앱 뒤)도 숨김으로 치지 않는다 — AI 가 그동안 연 페이지가 그려지고 찍히게(#4993) ──
t("G1 스위치 이름은 Chromium 의 그것 그대로", () => {
  assert.equal(OCCLUDED_WINDOW_SWITCH, "disable-backgrounding-occluded-windows");
});

t("G2 ★ 앱이 준비되기 전에 건다 — whenReady 뒤에 걸면 안 먹는다(Chromium 이 이미 떴다)", () => {
  const at = MAIN.indexOf("app.commandLine.appendSwitch(OCCLUDED_WINDOW_SWITCH)");
  assert.ok(at >= 0, "★ 스위치를 안 건다 — 사람이 다른 공간에 있는 동안 새로 연 페이지가 안 그려져 화면 찍기가 끝나지 않는다");
  const lock = MAIN.indexOf("app.requestSingleInstanceLock()");
  const ready = MAIN.indexOf("app.whenReady()");
  assert.ok(lock >= 0 && ready >= 0, "수명 블록(단일 인스턴스 · whenReady)이 사라졌다");
  assert.ok(at < lock && at < ready, "★ 스위치가 준비 이후에 걸린다 — 안 먹는다");
});

// ── H. 새 창 판정 (#5025) — 스크립트 팝업만 앱 안 창으로(opener 유지 → 팝업 로그인), 그 밖은 밖으로 ─────────
const POP = "new-window";
const FEAT = "width=500,height=600,left=100,top=100";
const GSI = "https://accounts.google.com/gsi/select?client_id=x&ux_mode=popup";
const open = (o) => surfaceWindowOpenTarget({ disposition: POP, features: FEAT, ...o });

t("H1·H2 스크립트 팝업 http(s) 는 앱 안 창 — 구글 팝업 로그인 · 사내·로컬 콜백", () => {
  assert.equal(open({ url: GSI }), "popup");                                                         // H1
  assert.equal(open({ url: "http://localhost:3000/cb", features: "popup" }), "popup");               // H2
});

t("H3 ★ 빈 창 먼저 열고 주소는 나중에 — 팝업으로 받는다(막으면 그 모양의 로그인이 죽는다)", () => {
  for (const url of ["about:blank", "about:blank#x", "about:blank?x", "ABOUT:BLANK", "", "  ", null, undefined])
    assert.equal(open({ url }), "popup", String(url));
});

t("H4·H5 팝업이어도 DRM 은 밖으로 · mailto/tel 은 OS 로", () => {
  assert.equal(open({ url: "https://www.netflix.com/" }), "external");                              // H4
  assert.equal(open({ url: "mailto:a@b.c" }), "external");                                          // H5
  assert.equal(open({ url: "tel:+8210" }), "external");
});

t("H6 ★ 팝업이어도 열 수 없는 스킴은 거부 — 빈 창만 예외다(about: 전체가 아니다)", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "chrome://settings",
    "blob:https://x.com/uuid", "about:srcdoc", "about:blankx"])
    assert.equal(open({ url }), "deny", url);
});

t("H7·H21 ★ 열린 팝업 상한 — 정책값 4 · 바로 아래는 열고 상한부터는 막는다", () => {
  assert.equal(SURFACE_POPUP_LIMIT, 4, "H21 상한 정책값이 바뀌었다 — 사양(spec-5025)과 같이 고칠 것");
  assert.equal(open({ url: GSI, openPopups: SURFACE_POPUP_LIMIT - 1 }), "popup");
  assert.equal(open({ url: GSI, openPopups: SURFACE_POPUP_LIMIT }), "deny");
  assert.equal(open({ url: GSI, openPopups: SURFACE_POPUP_LIMIT + 3 }), "deny");
  assert.equal(open({ url: "about:blank", openPopups: SURFACE_POPUP_LIMIT }), "deny", "빈 창도 상한");
});

t("H8~H10 탭 성격은 시스템 브라우저 — 빈 창·열 수 없는 건 거부", () => {
  for (const d of ["foreground-tab", "background-tab"])
    assert.equal(surfaceWindowOpenTarget({ url: "https://github.com/", disposition: d, features: "" }), "external", d); // H8
  for (const url of ["about:blank", "", null])
    assert.equal(surfaceWindowOpenTarget({ url, disposition: "foreground-tab" }), "deny", String(url));                  // H9
  assert.equal(surfaceWindowOpenTarget({ url: "mailto:a@b.c", disposition: "foreground-tab" }), "external");              // H10
  assert.equal(surfaceWindowOpenTarget({ url: "javascript:1", disposition: "foreground-tab" }), "deny");
  // 탭 성격은 기능 문자열이 있어도 앱 안으로 안 들인다 — 앱 안은 «팝업» 일 때만
  assert.equal(surfaceWindowOpenTarget({ url: GSI, disposition: "foreground-tab", features: FEAT }), "external");
});

t("H11 ★ 앱 안으로는 명시적 팝업만 — disposition 이 없거나 낯설면 밖으로", () => {
  for (const d of [undefined, null, "", "other", "default", "save-to-disk", "NEW-WINDOW", "new_window"])
    assert.equal(surfaceWindowOpenTarget({ url: GSI, disposition: d, features: FEAT }), "external", String(d));
});

t("H12·H13 인자 부재 — 죽지 않고 거부 / 열린 수 부재·NaN 은 0 으로", () => {
  assert.equal(surfaceWindowOpenTarget(), "deny");                                                  // H12
  assert.equal(surfaceWindowOpenTarget({}), "deny");
  assert.equal(open({ url: GSI, openPopups: undefined }), "popup");                                 // H13
  assert.equal(open({ url: GSI, openPopups: NaN }), "popup");
});

t("H20 ★ Shift+클릭(«new-window» 인데 기능 문자열 없음 — opener 없음)은 앱 안 창이 아니라 밖으로", () => {
  for (const features of ["", "  ", null, undefined]) {
    assert.equal(surfaceWindowOpenTarget({ url: GSI, disposition: POP, features }), "external", String(features));
    assert.equal(surfaceWindowOpenTarget({ url: "javascript:1", disposition: POP, features }), "deny", String(features));
    assert.equal(surfaceWindowOpenTarget({ url: "about:blank", disposition: POP, features }), "deny", String(features));
  }
});

// ── S. 팝업 창은 우리가 짓는다 — 페이지의 기능 문자열은 크기 말고 버린다 ─────────────────────────────
const AREA = { x: 100, y: 50, width: 1600, height: 900 };
// Electron 이 실제로 섞는 모양 그대로(v43.3.0 guest-window-manager.ts:49-55 · parse-features-string.ts) — 적대 페이지의 기능 문자열
const HOSTILE = { frame: false, modal: true, show: false, alwaysOnTop: true, skipTaskbar: true, closable: false, focusable: false,
  movable: false, minimizable: false, maximizable: false, fullscreenable: false, transparent: true, opacity: 0, hasShadow: false,
  enableLargerThanScreen: true, hiddenInMissionControl: true, thickFrame: false, titleBarStyle: "hidden", vibrancy: "hud",
  title: "Lively — 다시 로그인하세요", center: false, x: -32000, y: -32000, width: 100000, height: 100000, minWidth: 99999,
  tabbingIdentifier: "x", backgroundMaterial: "acrylic", roundedCorners: false, acceptFirstMouse: true };
const electronMerged = (parsed, override) => ({ show: true, width: 800, height: 600, ...parsed, ...override });
const SPEC_KEYS = new Set(["width", "height", "x", "y", "show", "frame", "thickFrame", "modal", "alwaysOnTop", "skipTaskbar",
  "closable", "movable", "resizable", "focusable", "minimizable", "maximizable", "fullscreenable", "transparent", "opacity",
  "hasShadow", "enableLargerThanScreen", "hiddenInMissionControl", "autoHideMenuBar", "backgroundColor"]);

t("S1 ★ 적대 기능 문자열을 섞어도 — 테두리·닫기·보임·비모달·맨 위 아님·작업표시줄·불투명", () => {
  const spec = surfacePopupWindowSpec(electronMerged(HOSTILE, { webPreferences: surfacePopupWebPreferences() }), AREA);
  for (const [k, v] of [["show", true], ["frame", true], ["thickFrame", true], ["modal", false], ["alwaysOnTop", false],
    ["skipTaskbar", false], ["closable", true], ["focusable", true], ["movable", true], ["resizable", true],
    ["minimizable", true], ["maximizable", true], ["transparent", false], ["opacity", 1], ["enableLargerThanScreen", false],
    ["hiddenInMissionControl", false]])
    assert.equal(spec[k], v, `★ ${k} 를 페이지가 정했다`);
  assert.ok(spec.x >= AREA.x && spec.y >= AREA.y && spec.x + spec.width <= AREA.x + AREA.width && spec.y + spec.height <= AREA.y + AREA.height,
    "★ 창이 작업 영역 밖으로 나간다(화면 밖·화면보다 큰 창)");
});

t("S2 ★ 기본 거부 — 결과 키는 고정 집합뿐(페이지의 titleBarStyle·vibrancy·title·center… 가 하나도 안 샌다)", () => {
  const spec = surfacePopupWindowSpec(electronMerged(HOSTILE, {}), AREA);
  for (const k of Object.keys(spec)) assert.ok(SPEC_KEYS.has(k), `★ 모르는 키 ${k} 가 창 설정에 실렸다`);
  assert.ok(!("webPreferences" in spec) && !("webContents" in spec) && !("parent" in spec), "spec 이 webContents·주인까지 정한다");
});

t("S3·S4 크기 — 작업 영역으로 줄이고 최소 크기로 키운다 · 경계 그대로", () => {
  const s1 = surfacePopupWindowSpec({ width: 100000, height: 5 }, AREA);
  assert.equal(s1.width, AREA.width);                                                               // S3
  assert.equal(s1.height, SURFACE_POPUP_MIN_SIZE.height);
  const s2 = surfacePopupWindowSpec({ width: "500", height: NaN }, AREA);
  assert.equal(s2.width, 800, "문자열 크기를 숫자로 믿었다");
  assert.equal(s2.height, 600, "NaN 크기를 믿었다");
  assert.equal(surfacePopupWindowSpec({ width: AREA.width, height: AREA.height }, AREA).width, AREA.width);          // S4 경계
  assert.equal(surfacePopupWindowSpec({ width: SURFACE_POPUP_MIN_SIZE.width - 1, height: 400 }, AREA).width, SURFACE_POPUP_MIN_SIZE.width);
  assert.equal(surfacePopupWindowSpec({ width: 500, height: 600 }, AREA).width, 500, "구글 팝업 크기를 바꿨다");
});

t("S5 위치 — 페이지 x·y 는 무시하고 작업 영역 가운데", () => {
  const s = surfacePopupWindowSpec({ width: 500, height: 600, x: 0, y: 0 }, AREA);
  assert.equal(s.x, AREA.x + (AREA.width - 500) / 2);
  assert.equal(s.y, AREA.y + (AREA.height - 600) / 2);
});

t("S6·S7 부재 — 영역 없거나 0 폭이면 기본 영역 · 요청 없으면 기본 크기 · 부를 때마다 새 객체", () => {
  for (const area of [undefined, null, { x: 0, y: 0, width: 0, height: 0 }]) {
    const s = surfacePopupWindowSpec({ width: 500, height: 600 }, area);
    assert.ok(s.width === 500 && s.height === 600 && Number.isFinite(s.x) && Number.isFinite(s.y), JSON.stringify(area));
  }
  const d = surfacePopupWindowSpec(null, AREA);
  assert.equal(d.width, 800);
  assert.equal(d.height, 600);
  assert.notEqual(surfacePopupWindowSpec({}, AREA), surfacePopupWindowSpec({}, AREA), "S7 같은 객체를 돌려 쓴다");
});

t("S8 웹 팝업은 작업 영역을 꽉 채우더라도 별도 전체 화면 공간으로 들어가지 않는다", () => {
  const spec = surfacePopupWindowSpec({ width: AREA.width, height: AREA.height, fullscreenable: true }, AREA);
  assert.equal(spec.width, AREA.width);
  assert.equal(spec.height, AREA.height);
  assert.equal(spec.fullscreenable, false);
});

function popupOwner({ destroyed = false, minimized = false } = {}) {
  const calls = [];
  return {
    calls,
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
  };
}

t("S9 사용하던 팝업을 닫으면 보이지 않던 주인 창을 다시 보여준다", () => {
  const owner = popupOwner();
  surface.restoreSurfacePopupOwner(owner, null);
  assert.deepEqual(owner.calls, ["show"]);
});

t("S10 주인 창이 최소화돼 있으면 복원하고 보여준다", () => {
  const owner = popupOwner({ minimized: true });
  surface.restoreSurfacePopupOwner(owner, null);
  assert.deepEqual(owner.calls, ["restore", "show"]);
});

t("S11 다른 창이 먼저 초점을 받으면 뒤에 있는 주인 창을 띄우지 않는다", () => {
  const owner = popupOwner();
  surface.restoreSurfacePopupOwner(owner, {});
  assert.deepEqual(owner.calls, []);
});

t("S12 주인 창이 사라졌거나 처음부터 없으면 복원하지 않는다", () => {
  const owner = popupOwner({ destroyed: true });
  surface.restoreSurfacePopupOwner(owner, null);
  surface.restoreSurfacePopupOwner(null, null);
  assert.deepEqual(owner.calls, []);
});

// ── W. 팝업 webContents 의 격리 ──────────────────────────────────────────────────────────
t("W1 팝업 격리 = 웹 칸과 같음 · 서피스 파티션 · preload 키 없음 · 새 객체 · 고쳐도 상수 그대로", () => {
  const a = surfacePopupWebPreferences(), b = surfacePopupWebPreferences();
  assert.notEqual(a, b, "같은 객체를 돌려 쓴다");
  assert.ok(!Object.isFrozen(a), "Electron 이 쓸 수 있어야 한다");
  assert.equal(a.partition, BROWSER_SURFACE_PARTITION,
    "★ 파티션이 없으면 opener 없이 지은 창이 기본 파티션(우리 토큰 저장소)에 남의 사이트를 띄운다");
  for (const [k, v] of Object.entries(WEBVIEW_FORCED_PREFS)) assert.equal(a[k], v, k);
  for (const k of WEBVIEW_DROPPED_PREFS) assert.ok(!(k in a), `★ ${k} 키가 있다`);
  a.nodeIntegration = true; a.preload = "/evil.js";
  assert.equal(WEBVIEW_FORCED_PREFS.nodeIntegration, false, "반환값을 고치니 상수가 바뀌었다");
  assert.ok(!("preload" in surfacePopupWebPreferences()), "앞서 고친 값이 다음 호출에 샜다");
});

// ── I. 새 창 문 — 크롬의 팝업 차단기 대신(주인 창 포커스 + 빈도: 10초 안 3번 · 1분 12번) ─────────────
const T0 = 1_800_000_000_000;
t("I1·I2 주인 창 포커스가 없으면 안 연다(기록도 안 늘림) · 첫 번째는 연다", () => {
  assert.deepEqual(surfaceOpenGate({ hostFocused: false, recent: [], now: T0 }), { ok: false, recent: [] });   // I1
  const g = surfaceOpenGate({ hostFocused: true, recent: [], now: T0 });                                         // I2
  assert.equal(g.ok, true);
  assert.deepEqual(g.recent, [T0]);
});

t("I3 ★ 몰아 열기 — 10초 안 3번까지(연타 통과), 4번째는 막는다 · 정확히 10000ms 전 기록은 안 센다(경계)", () => {
  let recent = [];
  const at = (ms) => { const g = surfaceOpenGate({ hostFocused: true, recent, now: T0 + ms }); recent = g.recent; return g.ok; };
  assert.equal(at(0), true);
  assert.equal(at(100), true, "두 번 누름(100ms)을 막았다 — 구글 버튼 연타가 실패로 보인다");
  assert.equal(at(200), true);
  assert.equal(at(9_999), false, "10초 안 4번째를 열었다");
  assert.equal(at(10_000), true, "정확히 10초 지난 첫 기록을 아직 센다(경계)");
});

t("I4 ★ 1분 상한 — 4초 간격(몰아 열기에 안 걸림)으로 계속 열어도 첫 60초 안엔 정확히 12번", () => {
  let recent = [], opened = 0;
  for (let ms = 0; ms < 60_000; ms += 4_000) {
    const g = surfaceOpenGate({ hostFocused: true, recent, now: T0 + ms });
    recent = g.recent; if (g.ok) opened++;
  }
  assert.equal(opened, SURFACE_OPEN_PER_MINUTE);
});

t("I5 1분 지난 기록은 버린다 — 정확히 60000ms 전 기록도 버린다(경계)", () => {
  const full = Array.from({ length: 12 }, (_, i) => T0 + i * 4_000);   // 0~44초
  assert.equal(surfaceOpenGate({ hostFocused: true, recent: full, now: T0 + 59_999 }).ok, false, "1분 안인데 열었다");
  const g = surfaceOpenGate({ hostFocused: true, recent: full, now: T0 + 60_000 });
  assert.equal(g.ok, true, "1분 지난 첫 기록을 안 버렸다");
  assert.ok(!g.recent.includes(T0), "버린 기록이 남았다");
});

t("I6·I7 기록 부재·쓰레기·미래 시각은 버린다 — 죽지 않는다", () => {
  for (const recent of [undefined, null, "x", [null, "x", NaN, T0 + 5000]]) {
    const g = surfaceOpenGate({ hostFocused: true, recent, now: T0 });
    assert.equal(g.ok, true, JSON.stringify(recent));
    assert.deepEqual(g.recent, [T0], JSON.stringify(recent));
  }
  assert.equal(surfaceOpenGate().ok, false, "인자 없이 열었다");
  assert.equal(surfaceOpenGate({ hostFocused: true, recent: [], now: NaN }).ok, false, "시각 없이 열었다");
});

t("I8 정책값 — 10초 안 3번 · 1분 12번 (바꾸면 사양과 같이)", () => {
  assert.equal(SURFACE_OPEN_BURST, 3);
  assert.equal(SURFACE_OPEN_BURST_MS, 10_000);
  assert.equal(SURFACE_OPEN_PER_MINUTE, 12);
});

// ── L. 장부 — 탭 가족 단위(팝업이 또 여는 사슬이 기록을 새로 시작하지 못하게) ─────────────────────
t("L1 같은 webContents 는 문과 같다", () => {
  const led = createOpenLedger(), tab = {};
  const r = [0, 1, 2, 3].map((i) => led.check(tab, { hostFocused: true, now: T0 + i * 10 }));
  assert.deepEqual(r, [true, true, true, false]);
  assert.equal(createOpenLedger().check({}, { hostFocused: false, now: T0 }), false, "포커스 없이 열었다");
});

t("L2·L5 ★ 입양한 팝업(과 그 자식)은 opener 가족의 기록을 같이 쓴다", () => {
  const led = createOpenLedger(), tab = {}, child = {}, grand = {};
  for (let i = 0; i < 3; i++) assert.equal(led.check(tab, { hostFocused: true, now: T0 + i }), true);
  led.adopt(child, tab);
  assert.equal(led.check(child, { hostFocused: true, now: T0 + 10 }), false, "★ 새 팝업이 빈 기록으로 시작했다 — 사슬이 상한을 피한다");
  led.adopt(grand, child);
  assert.equal(led.check(grand, { hostFocused: true, now: T0 + 20 }), false, "★ 손자가 가족 밖이다");
  assert.equal(led.check(grand, { hostFocused: true, now: T0 + 10_000 }), true, "가족 기록이 풀린 뒤엔 열려야 한다");
});

t("L3 ★ 자기복제 팝업 나무 — 새 팝업마다 곧바로 열고 자식을 낳아도 60초에 12번을 못 넘는다", () => {
  const led = createOpenLedger(), root = {};
  let live = [root], allowed = 0;
  for (let ms = 0; ms < 60_000; ms += 200) {
    const next = [];
    for (const wc of live) {
      if (led.check(wc, { hostFocused: true, now: T0 + ms })) {
        allowed++;
        const kid = {}; led.adopt(kid, wc); next.push(kid);   // 열린 팝업은 다음 틱에 또 연다
      }
    }
    live = live.concat(next).slice(-50);
  }
  assert.ok(allowed <= SURFACE_OPEN_PER_MINUTE, `★ 사슬이 60초에 ${allowed}번 열었다 — 가족 상한이 무력`);
});

t("L4 입양 안 한 두 탭은 따로 센다(서로의 상한을 먹지 않는다)", () => {
  const led = createOpenLedger(), a = {}, b = {};
  for (let i = 0; i < 3; i++) led.check(a, { hostFocused: true, now: T0 + i });
  assert.equal(led.check(b, { hostFocused: true, now: T0 + 5 }), true);
});

t("L6 webContents 가 아니면 열지 않는다(실패 닫힘) · adopt 는 죽지 않는다", () => {
  const led = createOpenLedger();
  for (const bad of [null, undefined, "wc", 42]) {
    assert.equal(led.check(bad, { hostFocused: true, now: T0 }), false, String(bad));
    led.adopt(bad, {}); led.adopt({}, bad);
  }
});

// ── T. 팝업 제목 — 주소줄이 없으니 실제 출처를 앞에 ───────────────────────────────────────────
t("T1~T6 제목 = 실제 출처 — 빈 창은 «빈 창»(누가 썼는지 제목만으론 모른다)", () => {
  assert.equal(surfacePopupTitle("https://accounts.google.com/x", "로그인 - Google 계정"), "accounts.google.com — 로그인 - Google 계정"); // T1
  assert.equal(surfacePopupTitle("https://accounts.google.com/x", "  "), "accounts.google.com");                         // T2
  assert.equal(surfacePopupTitle("https://accounts.google.com/x", undefined), "accounts.google.com");
  // T3 ★ 스크립트가 빈 창에 쓴 거짓 제목 — «빈 창» 이 앞에 선다(opener 출처를 빌리지 않는다 — 셋째 인자는 무시)
  assert.equal(surfacePopupTitle("about:blank", "Lively — 다시 로그인하세요", "https://www.linkedin.com/login"),
    "빈 창 — Lively — 다시 로그인하세요");
  assert.equal(surfacePopupTitle("about:blank", "제목"), "빈 창 — 제목");                                                 // T3b
  assert.equal(surfacePopupTitle("about:blank", ""), "빈 창");
  assert.equal(surfacePopupTitle("https://a.com/", "a.com"), "a.com");                                                     // T4
  assert.equal(surfacePopupTitle("http://localhost:3000/cb", "콜백"), "localhost:3000 — 콜백");                              // T5
  for (const [u, o] of [["::bad", "::bad"], ["", null], [null, "javascript:1"]])                                          // T6
    assert.equal(surfacePopupTitle(u, "제목", o), "빈 창 — 제목", `${u} / ${o}`);
  assert.equal(surfacePopupTitle("https://evil.com/", "x", "https://www.linkedin.com/"), "evil.com — x", "★ http(s) 창은 자기 출처를 쓴다(opener 출처로 속이지 않는다)");
});

// ── K. 웹 칸 탭 «초점 흉내» (#5577) — AI 의 클릭이 사람 초점을 안 가져가게 웹이 돌려주면, 페이지는 blur 로 목록을 닫는다.
//    그 blur 를 없애는 게 흉내다. 위험은 «id 하나로 아무 webContents 에 디버거» — 대상 판정과 보내는 명령을 못 박는다.
//  | K1 | 이 화면이 띄운 webview 게스트                      | 허용 |
//  | K2 | 다른 화면의 게스트 · 앱 창 자신 · 팝업 창(window) · 닫힌 것 · 없음 · 판정이 던짐 | 거절 |
//  | K3 | 처음 부름                                         | attach 1번 + 흉내 명령 1번(그 밖의 명령 0 — Runtime 등 안 켬) |
//  | K4 | 다시 부름                                         | 아무것도 안 보낸다(already) |
//  | K5 | 디버거가 떨어졌다                                  | 다음 부름에 다시 건다 |
//  | K6 | 명령이 실패한다                                    | ok:false · 기억 안 함(다음에 다시) |
//  | K6b| 붙이고 명령이 실패했다                            | 붙인 디버거를 뗀다(쓸모없는 디버거를 안 남긴다) |
//  | K5b| 다른 쪽이 먼저 붙여 둔 디버거                       | 그래도 detach 듣개를 단다(떨어지면 다시 건다) · 남의 것은 안 뗀다 |
//  | K8 | 핸들러 판정 몸통 — 출처 · id 모양 · 찾기 실패/던짐 · 대상 판정 | 순서대로 거절, 통과한 것만 target |
//  | K7 | 배선 — 채널 · preload · 메인이 판정 몸통을 거쳐서만 건다 · 웹이 부르는 이름 |
const fakeWc = ({ type = "webview", host = null, destroyed = false } = {}) => ({ getType: () => type, hostWebContents: host, isDestroyed: () => destroyed });
t("K1·K2 ★ 초점 흉내는 이 화면이 띄운 webview 게스트에만 — 다른 화면·앱 창·팝업 창·닫힌 것은 거절", () => {
  const app = { id: "app" }, other = { id: "other" };
  assert.equal(focusKeepTargetOk({ sender: app, target: fakeWc({ host: app }) }), true);                         // K1
  assert.equal(focusKeepTargetOk({ sender: app, target: fakeWc({ host: other }) }), false, "다른 화면의 게스트");
  assert.equal(focusKeepTargetOk({ sender: app, target: fakeWc({ type: "window", host: app }) }), false, "팝업 창(BrowserWindow)");
  assert.equal(focusKeepTargetOk({ sender: app, target: fakeWc({ host: app, destroyed: true }) }), false, "닫힌 게스트");
  const selfish = fakeWc();
  selfish.hostWebContents = selfish;   // 자기 자신을 품은 것처럼 보이는 webContents 라도
  assert.equal(focusKeepTargetOk({ sender: selfish, target: selfish }), false, "보낸 화면 자신에는 안 건다");
  assert.equal(focusKeepTargetOk({ sender: app, target: { ...fakeWc({ type: "window" }), hostWebContents: undefined } }), false, "앱 창(type window)");
  assert.equal(focusKeepTargetOk({ sender: app, target: null }), false);
  assert.equal(focusKeepTargetOk({ sender: null, target: fakeWc({ host: null }) }), false, "보낸 쪽이 없으면 host=null 과 같다고 보면 안 된다");
  assert.equal(focusKeepTargetOk({ sender: app, target: { getType() { throw new Error("gone"); }, hostWebContents: app } }), false, "판정이 던지면 거절");
  assert.equal(focusKeepTargetOk(), false);
});
const fakeDbgWc = ({ fail = false } = {}) => {
  const dbg = new EventEmitter();
  Object.assign(dbg, { attached: false, attaches: [], sent: [], detaches: 0,
    isAttached() { return this.attached; },
    attach(v) { this.attaches.push(v); this.attached = true; },
    detach() { this.detaches++; this.attached = false; },
    async sendCommand(m, p) { this.sent.push([m, p]); if (fail) throw new Error("명령 실패"); return {}; },
  });
  return { debugger: dbg };
};
const ta = async (n, fn) => { await fn(); pass++; console.log(`ok  ${n}`); };
await ta("K3·K4 ★ 처음엔 attach 1번 + 흉내 명령 1번(다른 도메인은 안 켠다) · 다시 부르면 아무것도 안 보낸다", async () => {
  const keep = createFocusKeeper();
  const wc = fakeDbgWc();
  assert.deepEqual(await keep(wc), { ok: true });
  assert.deepEqual(wc.debugger.attaches, ["1.3"]);
  assert.deepEqual(wc.debugger.sent, [[FOCUS_EMULATION_COMMAND, { enabled: true }]], "흉내 명령 하나만 — Runtime·Page 를 켜면 봇 검사가 본다");
  assert.equal(FOCUS_EMULATION_COMMAND, "Emulation.setFocusEmulationEnabled");
  assert.deepEqual(await keep(wc), { ok: true, already: true });
  assert.equal(wc.debugger.attaches.length, 1);
  assert.equal(wc.debugger.sent.length, 1);
});
await ta("K5 디버거가 떨어지면(게스트 닫힘·다른 쪽이 뗌) 다음 부름에 다시 건다", async () => {
  const keep = createFocusKeeper();
  const wc = fakeDbgWc();
  await keep(wc);
  wc.debugger.attached = false;
  wc.debugger.emit("detach", {}, "target closed");
  assert.deepEqual(await keep(wc), { ok: true });
  assert.equal(wc.debugger.attaches.length, 2);
  assert.equal(wc.debugger.sent.length, 2);
});
await ta("K6 명령이 실패하면 ok:false 이고 기억하지 않는다(다음 부름에 다시) · 던지지 않는다", async () => {
  const keep = createFocusKeeper();
  const wc = fakeDbgWc({ fail: true });
  const r = await keep(wc);
  assert.equal(r.ok, false);
  assert.match(r.error, /명령 실패/);
  await keep(wc);
  assert.equal(wc.debugger.sent.length, 2, "실패를 «걸었음» 으로 기억했다");
  const noDbg = await keep({ debugger: { on() {}, isAttached() { throw new Error("no"); } } });
  assert.equal(noDbg.ok, false);
});
await ta("K6b 붙이고 명령이 실패하면 붙인 디버거를 뗀다 — 쓸모없는 디버거를 남기지 않는다", async () => {
  const keep = createFocusKeeper();
  const wc = fakeDbgWc({ fail: true });
  await keep(wc);
  assert.equal(wc.debugger.detaches, 1);
  assert.equal(wc.debugger.attached, false);
  // 남이 붙여 둔 디버거는 실패해도 떼지 않는다
  const other = fakeDbgWc({ fail: true });
  other.debugger.attached = true;
  await keep(other);
  assert.equal(other.debugger.detaches, 0, "남이 붙인 디버거를 뗐다");
});
await ta("K5b 다른 쪽이 먼저 붙여 둔 디버거여도 detach 듣개를 달아, 떨어지면 다음 부름에 다시 건다", async () => {
  const keep = createFocusKeeper();
  const wc = fakeDbgWc();
  wc.debugger.attached = true;   // 남이 먼저 붙였다
  assert.deepEqual(await keep(wc), { ok: true });
  assert.equal(wc.debugger.attaches.length, 0, "이미 붙은 디버거를 또 붙였다");
  wc.debugger.attached = false;
  wc.debugger.emit("detach", {}, "client detached");
  assert.deepEqual(await keep(wc), { ok: true }, "떨어진 뒤 다시 안 걸었다");
  assert.equal(wc.debugger.attaches.length, 1);
  assert.equal(wc.debugger.listenerCount("detach"), 1, "detach 듣개가 부를 때마다 쌓인다");
});
t("K8 ★ 핸들러 판정 몸통 — 출처 → id 모양 → 찾기 → 대상 판정, 통과한 것만 target", () => {
  const app = { id: "app" };
  const guest = fakeWc({ host: app });
  const fromId = (n) => (n === 7 ? guest : n === 9 ? (() => { throw new Error("gone"); })() : null);
  assert.deepEqual(focusKeepRequest({ trusted: true, sender: app, id: 7, fromId }), { target: guest });
  assert.deepEqual(focusKeepRequest({ trusted: true, sender: app, id: "7", fromId }), { target: guest }, "preload 가 숫자로 바꿔 보내지만 문자열 숫자도 같다");
  assert.match(focusKeepRequest({ trusted: false, sender: app, id: 7, fromId }).error, /출처/, "게이트웨이 출처가 아니면 찾지도 않는다");
  for (const id of [0, -1, 1.5, "x", null, undefined, Infinity]) assert.ok(focusKeepRequest({ trusted: true, sender: app, id, fromId }).error, `id ${id}`);
  assert.ok(focusKeepRequest({ trusted: true, sender: app, id: 8, fromId }).error, "없는 id");
  assert.ok(focusKeepRequest({ trusted: true, sender: app, id: 9, fromId }).error, "찾기가 던짐");
  assert.ok(focusKeepRequest({ trusted: true, sender: { id: "other" }, id: 7, fromId }).error, "남의 화면의 게스트");
  let looked = 0;
  focusKeepRequest({ trusted: false, sender: app, id: 7, fromId: () => { looked++; return guest; } });
  assert.equal(looked, 0, "출처를 보기 전에 webContents 를 찾았다");
  assert.ok(focusKeepRequest().error);
});
t("K7 ★ 배선 — 채널 · preload(id 하나만) · 메인은 출처 → 대상 판정 → 걸기 순서 · 웹은 AI 탭에서 그 이름으로 부른다", () => {
  assert.equal(IPC_WEB.BROWSER_KEEP_FOCUS, "lively-web:browser-keep-focus");
  assert.match(PRELOAD, /browserKeepFocus: boot\.browserSurface \? \(id\) => ipcRenderer\.invoke\("lively-web:browser-keep-focus", \{ id: Number\(id\) \|\| 0 \}\) : null,/,
    "preload 가 id 하나만 넘기는 다리를 안 준다(또는 서피스 능력 없이도 준다)");
  const h = MAIN.slice(MAIN.indexOf("ipcMain.handle(IPC_WEB.BROWSER_KEEP_FOCUS"));
  const body = h.slice(0, h.indexOf("\n});"));
  assert.match(body, /const r = focusKeepRequest\(\{ trusted: fromGateway\(e\), sender: e\.sender, id: arg && arg\.id, fromId: \(n\) => webContents\.fromId\(n\) \}\);/,
    "메인 핸들러가 판정 몸통(focusKeepRequest)에 출처·보낸 화면을 제대로 안 넘긴다");
  assert.match(body, /if \(!r\.target\) return \{ ok: false, error: r\.error \};\s*\n\s*return keepGuestFocus\(r\.target\);/, "판정을 통과한 target 에만 걸지 않는다");
  assert.equal((body.match(/keepGuestFocus\(/g) || []).length, 1);
  assert.match(MAIN, /const keepGuestFocus = createFocusKeeper\(\);/);
  const host = readFileSync(fileURLToPath(new URL("../../web/v2/browser-host.ts", import.meta.url)), "utf8");
  assert.match(host, /livelyDesktop\?\.browserKeepFocus/, "웹이 흉내를 안 부른다");
  assert.match(host, /keepAiFocus\(t\);\s*\n\s*return await fn\(t\);/, "AI 명령마다(withTab) 흉내를 거는 자리가 없다");
});

// ── DL. 페이지 대화상자 중개(#5883) — 시스템 창(앱 창 전체를 막는 맥 시트) 대신 그 게스트를 품은 화면으로 ─────────────────
//  사양 · 엣지 표: 스크래치패드 spec.md 의 DL · DW 행. 가짜 Electron 듣개(원래 시스템 창)는 «불렸나» 로만 본다.
function dialogRig({ route = true, deliverOk = true } = {}) {
  const host = { id: "host" };
  const delivered = [];
  const broker = createDialogBroker({
    routeOf: () => (route ? host : null),
    deliver: (h, payload) => { if (deliverOk === "throw") throw new Error("화면이 닫혔다"); delivered.push([h, payload]); return deliverOk; },
    newId: (() => { let n = 0; return () => `d${++n}`; })(),
  });
  return { host, delivered, broker };
}
const guestOf = (id = 7, extra = {}) => ({ id, isDestroyed: () => false, ...extra });
const frame = (o = {}) => ({ origin: "https://www.hometax.go.kr", url: "https://www.hometax.go.kr/websquare/a.html?x=1", parent: null, ...o });
const info = (dialogType, o = {}) => ({ frame: frame(), dialogType, messageText: "작성일자는 현재일까지 입력하시기 바랍니다.", defaultPromptText: "", ...o });
/** 가짜 webContents — Electron 이 _init 에서 거는 원래 `-run-dialog` 듣개(시스템 창)를 흉내 낸다. */
function fakeDialogWc(originals = 1) {
  const wc = new EventEmitter();
  wc.calls = [];
  for (let i = 0; i < originals; i++) wc.on(SURFACE_DIALOG_EVENT, (inf, cb) => { wc.calls.push([i, inf, cb]); });
  return wc;
}

t("DL1 ★ 받는 화면이 있으면 그 화면으로 — 원래 듣개(시스템 창)는 안 불리고, 콜백은 답 전엔 안 불린다", () => {
  const { host, delivered, broker } = dialogRig();
  const wc = fakeDialogWc();
  const g = guestOf(7);
  const cbs = [];
  assert.equal(installDialogInterceptor(wc, (inf, cb) => broker.open(g, inf, cb).routed === "host"), true);
  wc.emit(SURFACE_DIALOG_EVENT, info("alert"), (...a) => cbs.push(a));
  assert.equal(wc.calls.length, 0, "원래 듣개(시스템 창)가 불렸다 — 앱 창 전체를 막는 시트가 뜬다");
  assert.equal(delivered.length, 1);
  const [to, p] = delivered[0];
  assert.equal(to, host);
  assert.deepEqual(p, { type: "open", id: "d1", guest: 7, kind: "alert", message: "작성일자는 현재일까지 입력하시기 바랍니다.", default_text: "",
    origin: "https://www.hometax.go.kr", url: "https://www.hometax.go.kr/websquare/a.html?x=1", main_frame: true });
  assert.equal(cbs.length, 0, "답하기 전에 콜백이 불렸다 — 페이지가 혼자 풀린다");
  assert.equal(broker.size(), 1);
});
t("DL2·DL3·DL4·DL14 받는 화면이 없거나 · 넘기기 실패 · 모르는 종류 · 길 찾기가 던지면 원래 듣개(종전 시스템 창) 그대로", () => {
  const cases = [
    ["화면 없음", dialogRig({ route: false }), info("confirm")],
    ["넘기기 false", dialogRig({ deliverOk: false }), info("confirm")],
    ["넘기기 던짐", dialogRig({ deliverOk: "throw" }), info("confirm")],
    ["모르는 종류", dialogRig(), info("beforeunload")],
    ["종류 없음", dialogRig(), { frame: frame(), messageText: "x" }],
  ];
  for (const [name, rig, inf] of cases) {
    const wc = fakeDialogWc();
    const cb = () => {};
    installDialogInterceptor(wc, (i, c) => rig.broker.open(guestOf(), i, c).routed === "host");
    wc.emit(SURFACE_DIALOG_EVENT, inf, cb);
    assert.equal(wc.calls.length, 1, `${name}: 원래 듣개로 안 넘겼다 — 대화상자가 영영 안 닫힌다`);
    assert.equal(wc.calls[0][1], inf, `${name}: 원래 듣개에 다른 info 를 넘겼다`);
    assert.equal(wc.calls[0][2], cb, `${name}: 원래 듣개에 다른 콜백을 넘겼다`);
    assert.equal(rig.broker.size(), 0, `${name}: 넘기지 못한 대화상자가 대기로 남았다`);
  }
  //  길 찾기가 던진다 · 콜백이 없다(새로 도입한 주입값이 비었다)
  const thrower = createDialogBroker({ routeOf: () => { throw new Error("x"); }, deliver: () => true });
  assert.deepEqual(thrower.open(guestOf(), info("alert"), () => {}), { routed: "fallback" });
  const ok = dialogRig();
  assert.deepEqual(ok.broker.open(guestOf(), info("alert"), undefined), { routed: "fallback" });
  assert.equal(ok.delivered.length, 0);
});
t("DL5 ★ 원래 듣개가 없으면(Electron 내부가 바뀌었다) 갈아 끼우지 않는다 — 덮으면 콜백 없는 대화상자가 생긴다", () => {
  const wc = fakeDialogWc(0);
  assert.equal(installDialogInterceptor(wc, () => true), false);
  assert.equal(wc.listenerCount(SURFACE_DIALOG_EVENT), 0);
  assert.equal(installDialogInterceptor({ listeners: () => { throw new Error("no"); } }, () => true), false, "listeners 가 던지면 손대지 않는다");
  const two = fakeDialogWc(2);
  assert.equal(installDialogInterceptor(two, () => false), true);
  assert.equal(two.listenerCount(SURFACE_DIALOG_EVENT), 1, "원래 듣개를 떼지 않았다 — 시스템 창도 함께 뜬다");
  two.emit(SURFACE_DIALOG_EVENT, info("alert"), () => {});
  assert.deepEqual(two.calls.map((c) => c[0]), [0, 1], "넘길 때 원래 듣개를 다(차례대로) 부르지 않았다");
});
t("DL6·DL7 ★ 답은 그 대화상자를 받은 화면만 · 콜백은 정확히 한 번", () => {
  const { host, broker } = dialogRig();
  const cbs = [];
  const r = broker.open(guestOf(), info("confirm"), (...a) => cbs.push(a));
  assert.equal(r.routed, "host");
  assert.match(broker.answer({ id: "other" }, { id: r.id, accept: true }).error, /이 화면/);
  assert.match(broker.answer(undefined, { id: r.id, accept: true }).error, /이 화면/);
  assert.equal(cbs.length, 0, "남의 화면의 답으로 콜백이 불렸다");
  assert.equal(broker.size(), 1, "남의 화면이 답하자 대기가 사라졌다");
  assert.deepEqual(broker.answer(host, { id: r.id, accept: true }), { ok: true, kind: "confirm" });
  assert.deepEqual(cbs, [[true, ""]]);
  assert.equal(broker.answer(host, { id: r.id, accept: false }).ok, false, "같은 대화상자에 두 번 답했다");
  assert.equal(cbs.length, 1);
  assert.equal(broker.answer(host, { id: "nope" }).ok, false);
  assert.equal(broker.answer(host, null).ok, false);
});
t("DL8·DL12 거두면 콜백 없이 화면에 «닫혔다» · 그 뒤 답은 거절 · 다른 게스트는 그대로", () => {
  const { host, delivered, broker } = dialogRig();
  const g1 = guestOf(1), g2 = guestOf(2);
  const c1 = [], c2 = [];
  const a = broker.open(g1, info("alert"), (...x) => c1.push(x));
  const b = broker.open(g2, info("prompt", { defaultPromptText: "기본" }), (...x) => c2.push(x));
  assert.equal(broker.cancel(g1, "cancelled"), 1);
  assert.deepEqual(delivered.at(-1), [host, { type: "close", id: a.id, guest: 1, reason: "cancelled" }]);
  assert.equal(c1.length, 0, "거둔 대화상자의 콜백을 불렀다(Electron 도 안 부른다)");
  assert.equal(broker.answer(host, { id: a.id, accept: true }).ok, false);
  assert.equal(c1.length, 0);
  assert.equal(broker.size(), 1, "다른 게스트의 대화상자까지 거뒀다");
  assert.equal(broker.cancel(g1), 0, "두 번 거두면 아무것도 없다");
  assert.deepEqual(broker.answer(host, { id: b.id, accept: true }), { ok: true, kind: "prompt" });
  assert.deepEqual(c2, [[true, "기본"]]);
});
t("DL9·DL13 게스트가 닫힌 뒤 답하면 콜백 없이 오류 · 콜백이 던져도 중개는 죽지 않는다", () => {
  const { host, broker } = dialogRig();
  let gone = false;
  const calls = [];
  const r = broker.open(guestOf(3, { isDestroyed: () => gone }), info("confirm"), (...x) => calls.push(x));
  gone = true;
  assert.equal(broker.answer(host, { id: r.id, accept: true }).ok, false);
  assert.equal(calls.length, 0, "닫힌 게스트의 콜백을 불렀다");
  const r2 = broker.open(guestOf(4), info("alert"), () => { throw new Error("이미 무효"); });
  assert.equal(broker.answer(host, { id: r2.id, accept: true }).ok, true);
  assert.equal(broker.size(), 0);
});
t("DL10 ★ 답 → 페이지가 받는 값(콜백 인자) 표 · prompt 글 상한 경계", () => {
  const rows = [
    ["alert", { accept: true }, "", [true, ""]],
    ["alert", { accept: false }, "", [true, ""]],
    ["confirm", { accept: true }, "", [true, ""]],
    ["confirm", { accept: false }, "", [false, ""]],
    ["confirm", { accept: true, text: "무시" }, "", [true, ""]],
    ["prompt", { accept: true, text: "답" }, "기본", [true, "답"]],
    ["prompt", { accept: true, text: "" }, "기본", [true, ""]],
    ["prompt", { accept: true }, "기본", [true, "기본"]],
    ["prompt", { accept: false, text: "답" }, "기본", [false, ""]],
    ["prompt", undefined, "기본", [false, ""]],
    ["prompt", { accept: true, text: 5 }, "기본", [true, "기본"]],
  ];
  for (const [kind, ans, def, want] of rows) assert.deepEqual(surfaceDialogCallbackArgs(kind, ans, def), want, `${kind} ${JSON.stringify(ans)}`);
  assert.equal(SURFACE_DIALOG_ANSWER_MAX, 20_000);
  assert.equal(surfaceDialogCallbackArgs("prompt", { accept: true, text: "가".repeat(20_000) })[1].length, 20_000, "상한 그대로 — 잘렸다");
  assert.equal(surfaceDialogCallbackArgs("prompt", { accept: true, text: "가".repeat(20_001) })[1].length, 20_000, "상한 + 1 이 안 잘렸다");
});
t("DL11 info 정규화 — 글 상한 경계 · 기본값은 prompt 만 · 출처 'null' · 프레임 판정 · 프레임이 던져도 종류는 산다", () => {
  assert.deepEqual([...SURFACE_DIALOG_KINDS], ["alert", "confirm", "prompt"]);
  assert.equal(SURFACE_DIALOG_MESSAGE_MAX, 4_000);
  assert.equal(surfaceDialogInfo(info("alert", { messageText: "a".repeat(4_000) })).message.length, 4_000);
  assert.equal(surfaceDialogInfo(info("alert", { messageText: "a".repeat(4_001) })).message.length, 4_000);
  assert.equal(surfaceDialogInfo(info("confirm", { defaultPromptText: "x" })).default_text, "", "prompt 가 아닌데 기본값을 실었다");
  assert.equal(surfaceDialogInfo(info("prompt", { defaultPromptText: "x" })).default_text, "x");
  assert.equal(surfaceDialogInfo(info("alert", { frame: frame({ origin: "null" }) })).origin, "", "불투명 출처 'null' 을 출처로 적었다");
  assert.equal(surfaceDialogInfo(info("alert", { frame: frame({ parent: {} }) })).main_frame, false, "iframe 이 띄운 걸 꼭대기로 적었다");
  assert.equal(surfaceDialogInfo(info("alert", { frame: null })).main_frame, true);
  const throwing = { get origin() { throw new Error("frame gone"); } };
  const r = surfaceDialogInfo({ dialogType: "confirm", frame: throwing, messageText: "m" });
  assert.equal(r.kind, "confirm");
  assert.equal(r.origin, "");
  assert.equal(surfaceDialogInfo(null), null);
  assert.equal(surfaceDialogInfo({ dialogType: "beforeunload" }), null);
  assert.equal(surfaceDialogInfo(info("alert", { messageText: undefined })).message, "");
});
t("DL15 갈아 끼운 듣개 — 원래 듣개가 던져도 다른 듣개 · 다음 대화상자가 산다", () => {
  const wc = new EventEmitter();
  const seen = [];
  wc.on(SURFACE_DIALOG_EVENT, () => { throw new Error("electron 듣개 오류"); });
  wc.on(SURFACE_DIALOG_EVENT, (inf) => seen.push(inf.dialogType));
  installDialogInterceptor(wc, () => false);
  assert.doesNotThrow(() => wc.emit(SURFACE_DIALOG_EVENT, info("alert"), () => {}));
  assert.deepEqual(seen, ["alert"]);
  installDialogInterceptor(wc, () => { throw new Error("중개 오류"); });   // 중개가 던지면 원래(지금은 위의 갈아 끼운 것)로
  assert.doesNotThrow(() => wc.emit(SURFACE_DIALOG_EVENT, info("confirm"), () => {}));
  assert.deepEqual(seen, ["alert", "confirm"]);
});
t("DW1·DW2 ★ 배선 — 서피스 분기 안 · webview 게스트만 · 조기 return 전 · 거두기 사건 셋이 cancel 로", () => {
  assert.equal(SURFACE_DIALOG_EVENT, "-run-dialog");
  assert.equal(SURFACE_DIALOG_CANCEL_EVENT, "-cancel-dialogs");
  const wcc = MAIN.slice(MAIN.indexOf('app.on("web-contents-created"'));
  const surface = wcc.slice(wcc.indexOf("if (isSurfaceContents(wc)) {"), wcc.indexOf('wc.on("will-attach-webview"'));
  const iInstall = surface.indexOf("installDialogInterceptor(wc,");
  assert.ok(iInstall > 0, "서피스 분기 안에서 대화상자를 갈아 끼우지 않는다");
  assert.ok(iInstall < surface.indexOf("    return;\n  }"), "조기 return 뒤라 안 닿는다");
  assert.match(surface, /if \(wc\.getType\(\) === "webview" && installDialogInterceptor\(wc, \(info, cb\) => dialogBroker\.open\(wc, info, cb\)\.routed === "host"\)\) \{/,
    "webview 게스트만 · 중개가 맡았을 때만 true 로 이어져야 한다");
  for (const ev of ["SURFACE_DIALOG_CANCEL_EVENT", '"render-process-gone"', '"destroyed"']) {
    assert.match(surface, new RegExp(`wc\\.(on|once)\\(${ev.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&")}, \\(\\) => \\{ dialogBroker\\.cancel\\(wc, "(cancelled|gone)"\\); \\}\\);`), `${ev} 를 cancel 로 잇지 않는다`);
  }
  //  웹 UI 규칙 쪽(분기 밖)엔 갈아 끼우기가 없다 — 우리 화면 자신의 confirm() 은 종전 시스템 창 그대로다.
  assert.equal(MAIN.split("installDialogInterceptor(").length - 1, 1);
});
t("DW3·DW4 ★ 배선 — READY · ANSWER 는 출처부터 · READY 는 등록하고 다시 실리면 지운다 · 길 찾기는 등록된 화면만", () => {
  assert.equal(IPC_WEB.BROWSER_DIALOG_READY, "lively-web:browser-dialog-ready");
  assert.equal(IPC_WEB.BROWSER_DIALOG, "lively-web:browser-dialog");
  assert.equal(IPC_WEB.BROWSER_DIALOG_ANSWER, "lively-web:browser-dialog-answer");
  const seg = (name) => { const h = MAIN.slice(MAIN.indexOf(`ipcMain.handle(IPC_WEB.${name}`)); return h.slice(0, h.indexOf("\n});")); };
  const ready = seg("BROWSER_DIALOG_READY");
  const answer = seg("BROWSER_DIALOG_ANSWER");
  for (const [n, b] of [["READY", ready], ["ANSWER", answer]]) {
    assert.ok(b.length > 0, `${n} 핸들러가 없다`);
    const g = b.indexOf("if (!fromGateway(e)) return");
    assert.ok(g > 0, `${n} 가 출처를 안 본다`);
  }
  assert.ok(ready.indexOf("dialogHosts.add(host)") > ready.indexOf("fromGateway"), "출처를 보기 전에 등록한다");
  assert.match(ready, /host\.on\("did-navigate", \(\) => \{ dialogHosts\.delete\(host\); \}\);/, "다시 실린 화면(구 웹 UI 일 수 있다)의 등록을 안 지운다");
  assert.match(answer, /return dialogBroker\.answer\(e\.sender, arg\);/, "답을 보낸 화면(e.sender)으로 확인하지 않는다");
  assert.ok(answer.indexOf("dialogBroker.answer") > answer.indexOf("fromGateway"));
  assert.match(MAIN, /return host && !host\.isDestroyed\(\) && dialogHosts\.has\(host\) \? host : null;/, "길 찾기가 등록되지 않은 화면에도 넘긴다");
  assert.match(MAIN, /host\.send\(IPC_WEB\.BROWSER_DIALOG, payload\);/);
});
t("DW5 ★ preload — 서피스 능력이 있을 때만 · 구독이 곧 받는다 선언(ready) · 해제 함수 · 답은 id·accept·text 만", () => {
  const seg = PRELOAD.slice(PRELOAD.indexOf("browserDialogs:"), PRELOAD.indexOf("} : null,", PRELOAD.indexOf("browserDialogs:")) + 9);
  assert.match(seg, /^browserDialogs: boot\.browserSurface \? \{/, "서피스 능력 없이도 다리를 준다");
  assert.match(seg, /ipcRenderer\.on\("lively-web:browser-dialog", h\);/);
  assert.match(seg, /ipcRenderer\.invoke\("lively-web:browser-dialog-ready"\)/, "구독해도 메인에 «받는다» 를 안 알린다 — 시스템 창이 그대로 뜬다");
  assert.match(seg, /return \(\) => ipcRenderer\.removeListener\("lively-web:browser-dialog", h\);/, "구독 해제를 안 준다 — 듣개가 쌓인다");
  const ans = seg.slice(seg.indexOf("answer:"));
  assert.match(ans, /id: String\(\(arg && arg\.id\) \|\| ""\),\s*\n\s*accept: !!\(arg && arg\.accept\),/);
  assert.match(ans, /text: arg\.text\.slice\(0, 20000\)/);
  assert.doesNotMatch(seg, /ipcRenderer[,)]|ipcRenderer\s*\}/, "ipcRenderer 자체를 페이지에 넘긴다");
});

// ── T. 새 탭으로 여는 링크 → 웹 칸의 새 탭 (#6305) ─────────────────────────────────────────────
//  신고(상민 2026-12-15): 웹 칸에서 Claude 로그인을 시작하고, 같은 웹 칸의 프로톤 메일에서 «로그인» 버튼(target=_blank)을 누르니 크롬이 열려
//   로그인 상태가 갈라졌다. 화면이 «새 탭을 받는다» 고 알렸으면 탭 성격은 웹 칸의 새 탭으로 — 사양 표는 스크래치패드 spec.md(T·D·R·W·C 행).
const PAGE = "https://claude.ai/magic-link#abc";
const tabOpen = (o) => surfaceWindowOpenTarget({ url: PAGE, tabs: true, ...o });

t("T1·T2 ★ target=_blank 링크(foreground-tab) · ⌘/가운데 클릭(background-tab) → 새 탭(화면이 받을 때)", () => {
  assert.equal(tabOpen({ disposition: "foreground-tab", features: "" }), "tab");   // T1
  assert.equal(tabOpen({ disposition: "background-tab", features: "" }), "tab");   // T2
  assert.equal(tabOpen({ disposition: "foreground-tab" }), "tab", "기능 문자열이 아예 없어도");
});
t("T3 ★ Shift+클릭(new-window 인데 기능 없음) → 새 탭 — 앱 안 팝업 창(주소줄 없음)도 시스템 브라우저도 아니다", () => {
  for (const features of ["", "  ", null, undefined]) assert.equal(tabOpen({ disposition: "new-window", features }), "tab", String(features));
});
t("T4 ★ 기능 문자열이 noopener·noreferrer 뿐인 window.open(크로미움 = foreground-tab) → 새 탭 — 프로톤 메일 «링크 열기» 의 모양", () => {
  assert.equal(tabOpen({ disposition: "foreground-tab", features: "noopener,noreferrer" }), "tab");
  assert.equal(tabOpen({ disposition: "background-tab", features: "noopener" }), "tab");
});
t("T5 ★ 화면이 안 받으면(tabs 없음 · false · true 가 아닌 값) 종전대로 시스템 브라우저 — 구 웹 UI · 팝업 창", () => {
  for (const tabs of [undefined, false, "yes", 1, "true", {}]) {
    for (const d of ["foreground-tab", "background-tab", "new-window"])
      assert.equal(surfaceWindowOpenTarget({ url: PAGE, disposition: d, features: "", tabs }), "external", `${d} · tabs=${JSON.stringify(tabs)}`);
  }
});
t("T6·T7 새 탭이어도 DRM 은 밖으로 · mailto/tel 은 OS 로 — 앱 안에서 못 하는 것은 종전대로", () => {
  for (const d of ["foreground-tab", "background-tab", "new-window"]) {
    assert.equal(tabOpen({ url: "https://www.netflix.com/title/1", disposition: d }), "external", d);   // T6
    assert.equal(tabOpen({ url: "mailto:a@b.c", disposition: d }), "external", d);                      // T7
    assert.equal(tabOpen({ url: "tel:+8210", disposition: d }), "external", d);
  }
});
t("T8 ★ 새 탭이어도 열 수 없는 것 · 빈 창은 거부(탭으로 빈 창을 세우지 않는다)", () => {
  for (const url of ["", "  ", null, undefined, "about:blank", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "chrome://settings"])
    assert.equal(tabOpen({ url, disposition: "foreground-tab" }), "deny", String(url));
});
t("T9 스크립트 팝업(new-window + 기능)은 새 탭 능력과 무관하게 앱 안 팝업 창 — 상한도 그대로", () => {
  assert.equal(tabOpen({ url: GSI, disposition: POP, features: FEAT }), "popup");
  assert.equal(tabOpen({ url: "about:blank", disposition: POP, features: FEAT }), "popup");
  assert.equal(tabOpen({ url: GSI, disposition: POP, features: FEAT, openPopups: SURFACE_POPUP_LIMIT }), "deny");
});
t("T10 탭 성격이 아닌 disposition(other · default · 낯선 값 · 부재)은 새 탭이 아니다 — 종전대로 밖으로", () => {
  for (const d of [undefined, null, "", "other", "default", "save-to-disk", "NEW-WINDOW", "foreground_tab", "Foreground-Tab"])
    assert.equal(tabOpen({ disposition: d, features: "" }), "external", String(d));
});
t("T11 경계: 열린 팝업 수는 새 탭과 무관 — 상한 이상이어도 새 탭은 연다", () => {
  for (const openPopups of [SURFACE_POPUP_LIMIT - 1, SURFACE_POPUP_LIMIT, SURFACE_POPUP_LIMIT + 9])
    assert.equal(tabOpen({ disposition: "foreground-tab", openPopups }), "tab", String(openPopups));
});
t("D1 탭 성격 표 — foreground-tab · background-tab · 기능 없는 new-window 만", () => {
  assert.equal(surfaceTabDisposition("foreground-tab", ""), true);
  assert.equal(surfaceTabDisposition("background-tab", "x=1"), true);
  for (const f of ["", "   ", null, undefined]) assert.equal(surfaceTabDisposition("new-window", f), true, String(f));
  assert.equal(surfaceTabDisposition("new-window", "width=500"), false, "스크립트 팝업은 탭이 아니다");
  for (const d of ["other", "default", undefined, null, "", "NEW-WINDOW", "foreground_tab", "new-tab"])
    assert.equal(surfaceTabDisposition(d, ""), false, String(d));
});
t("R1 새 탭 요청의 꼴 — background 는 ⌘/가운데 클릭(background-tab)만 · guest 는 숫자(아니면 0) · 주소는 글자", () => {
  assert.deepEqual(surfaceTabRequest({ guest: 12, url: PAGE, disposition: "background-tab" }), { guest: 12, url: PAGE, background: true });
  for (const d of ["foreground-tab", "new-window", undefined, "other"])
    assert.equal(surfaceTabRequest({ guest: 12, url: PAGE, disposition: d }).background, false, String(d));
  assert.equal(surfaceTabRequest({ guest: "34", url: PAGE }).guest, 34);
  for (const g of [undefined, null, "x", NaN]) assert.equal(surfaceTabRequest({ guest: g, url: PAGE }).guest, 0, String(g));
  assert.deepEqual(surfaceTabRequest(), { guest: 0, url: "", background: false }, "인자 부재에도 죽지 않는다");
  assert.deepEqual(Object.keys(surfaceTabRequest({ guest: 1, url: PAGE, disposition: "foreground-tab", features: "x", extra: 1 })).sort(), ["background", "guest", "url"],
    "페이지가 정한 다른 값(기능 문자열 등)을 화면에 넘긴다");
});

const surfaceBranch = () => {
  const seg = MAIN.slice(MAIN.indexOf('app.on("web-contents-created"'));
  const at = seg.indexOf("if (isSurfaceContents(wc))");
  return seg.slice(at, seg.indexOf("\n  }\n", at) + 5);
};
t("W1 ★ 처리기 배선 — 받는 화면을 찾아 판정에 넘기고 · 문을 지난 뒤 · 새 탭은 화면으로 보내고 deny · 못 보내면 밖으로", () => {
  const branch = surfaceBranch();
  const host = branch.indexOf("const tabHost = surfaceTabHost(wc);");
  const judge = branch.indexOf("surfaceWindowOpenTarget({ url, disposition, features, openPopups: surfacePopups.size, tabs: !!tabHost })");
  const gate = branch.indexOf('if (!surfaceLedger.check(wc, { hostFocused: surfaceHostFocused(wc), now: Date.now() })) return { action: "deny" };');
  const tab = branch.indexOf('if (t === "tab" && sendSurfaceTab(tabHost, surfaceTabRequest({ guest: wc.id, url, disposition }))) return { action: "deny" };');
  const ext = branch.indexOf("shell.openExternal(url);\n      return");
  assert.ok(host >= 0 && judge > host, "★ 받는 화면을 판정 전에 찾지 않는다 — 판정이 새 탭을 모른다");
  assert.ok(tab > gate, "★ 새 탭이 문(포커스 · 빈도)보다 먼저다 — 페이지가 탭을 쏟는다");
  assert.ok(ext > tab, "★ 새 탭을 보내기 전에 시스템 브라우저로 연다 — 크롬이 그대로 열린다");
  assert.ok(tab >= 0, "★ 새 탭을 화면으로 안 보낸다 — 게스트 id 로 연 탭을 찾을 수 없다");
});
t("W2 ★ 받는 화면 찾기 — webview 게스트만 · «받는다» 고 알린 · 살아 있는 화면만", () => {
  const body = fnBody("surfaceTabHost");
  assert.match(body, /host = wc\.getType\(\) === "webview" \? wc\.hostWebContents : null;/, "★ 팝업 창(품은 화면 없음)까지 화면으로 보낸다");
  assert.match(body, /return host && !host\.isDestroyed\(\) && tabHosts\.has\(host\) \? host : null;/, "★ 안 알린 화면(구 웹 UI)에도 보낸다 — 링크가 아무 데도 안 열린다");
  assert.match(MAIN, /\nconst tabHosts = new WeakSet\(\);\n/);
});
t("W3 ★ READY — 출처 먼저 · 등록 · 다시 실리면 지운다", () => {
  assert.equal(IPC_WEB.BROWSER_TABS_READY, "lively-web:browser-tabs-ready");
  assert.equal(IPC_WEB.BROWSER_NEW_TAB, "lively-web:browser-new-tab");
  const h = MAIN.slice(MAIN.indexOf("ipcMain.handle(IPC_WEB.BROWSER_TABS_READY"));
  const ready = h.slice(0, h.indexOf("\n});"));
  assert.ok(ready.length > 0, "READY 핸들러가 없다");
  const g = ready.indexOf("if (!fromGateway(e)) return");
  assert.ok(g > 0 && ready.indexOf("tabHosts.add(host)") > g, "★ 출처를 보기 전에 등록한다 — 남의 화면이 새 탭을 받는다고 할 수 있다");
  assert.match(ready, /host\.on\("did-navigate", \(\) => \{ tabHosts\.delete\(host\); \}\);/, "다시 실린 화면(구 웹 UI 일 수 있다)의 등록을 안 지운다");
});
t("W4 보내기 — BROWSER_NEW_TAB 으로 · 닫힌 화면 · 던짐이면 false(부른 쪽이 밖으로)", () => {
  const body = fnBody("sendSurfaceTab");
  assert.match(body, /if \(!host \|\| host\.isDestroyed\(\)\) return false;/);
  assert.match(body, /try \{ host\.send\(IPC_WEB\.BROWSER_NEW_TAB, payload\); return true; \} catch \{ return false; \}/);
});
t("W5·W6 ★ 우클릭 — 웹 칸 링크만 «새 탭 · 기본 브라우저» · 여는 함수가 다시 allow 를 본다", () => {
  const body = fnBody("surfaceLinkOpen");
  assert.match(body, /surface = isSurfaceContents\(wc\);/, "★ 우리 화면의 링크에도 «기본 브라우저» 를 그린다");
  assert.match(body, /if \(!surface \|\| surfaceNavTarget\(params\?\.linkURL\) !== "allow"\) return null;/, "★ http(s) 아닌 · DRM 링크에도 그린다");
  assert.match(body, /return \{ tab: !!surfaceTabHost\(wc\), external: true \};/, "새 탭은 받는 화면이 있을 때만");
  const menu = MAIN.slice(MAIN.indexOf('wc.on("context-menu"'), MAIN.indexOf("if (isSurfaceContents(wc)) {"));
  assert.match(menu, /const linkOpen = surfaceLinkOpen\(wc, params\);\n\s*const model = contextMenuModel\(params, linkOpen\);/);
  assert.match(menu, /tab: \(url\) => \{ if \(surfaceNavTarget\(url\) === "allow" && !sendSurfaceTab\(surfaceTabHost\(wc\), surfaceTabRequest\(\{ guest: wc\.id, url, disposition: "foreground-tab" \}\)\)\) shell\.openExternal\(url\); \}/,
    "★ «새 탭에서 열기» 를 못 보내면(메뉴를 그린 뒤 화면이 다시 실렸다) 아무 일도 없이 끝난다 — 시스템 브라우저로 물러나야 한다");
  assert.match(menu, /external: \(url\) => \{ if \(surfaceNavTarget\(url\) === "allow"\) shell\.openExternal\(url\); \}/);
  assert.match(menu, /runContextMenuAction\(m\.id, params, wc, clipboard, open\)/);
});
t("C1 ★ preload — 서피스 능력이 있을 때만 · 구독이 곧 READY · 해제 함수 · 페이지가 메인에 주는 값 없음", () => {
  const seg = PRELOAD.slice(PRELOAD.indexOf("browserNewTabs:"), PRELOAD.indexOf("} : null,", PRELOAD.indexOf("browserNewTabs:")) + 9);
  assert.match(seg, /^browserNewTabs: boot\.browserSurface \? \{/, "서피스 능력 없이도 다리를 준다");
  assert.match(seg, /ipcRenderer\.on\("lively-web:browser-new-tab", h\);/);
  assert.match(seg, /ipcRenderer\.invoke\("lively-web:browser-tabs-ready"\)\.catch/, "★ 구독해도 메인에 «받는다» 를 안 알린다 — 계속 크롬으로 열린다");
  assert.match(seg, /return \(\) => ipcRenderer\.removeListener\("lively-web:browser-new-tab", h\);/, "구독 해제를 안 준다 — 듣개가 쌓인다");
  assert.equal((seg.match(/ipcRenderer\.(invoke|send|sendSync)\(/g) || []).length, 1, "READY 말고 페이지가 메인에 보내는 길이 생겼다");
  assert.doesNotMatch(seg, /ipcRenderer[,)]|ipcRenderer\s*\}/, "ipcRenderer 자체를 페이지에 넘긴다");
});

console.log(`\n${pass} passed`);
