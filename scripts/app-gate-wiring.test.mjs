#!/usr/bin/env node
// #5965 셀프서브 온보딩 — **배선**. 판정(app-gate-rules) · 모달(app-gate-modal) · «이 컴퓨터» 칸(me-computer)은 각자의 시험이 재고,
//  여기는 그것들이 «제자리에 꽂혔는가» 만 잰다 — 화면 · DB 없이 소스에서(scripts/vault-switch.test.mjs 와 같은 방식).
//  왜 따로: 조각이 다 옳아도 부팅이 묻는 순서가 하나 바뀌면(처음 설정 진입이 문 판정보다 앞이면) 브라우저에서 처음 설정이 그대로 뜬다 —
//   합의한 흐름(«웹에서는 홈 위 모달로 앱 받기까지»)이 조용히 사라지고, 조각의 시험은 전부 초록이다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  W1  부팅은 문 상태를 **처음 설정 자동 진입 판정보다 먼저** 읽는다 · 문이 서면 자동 진입 가지는 타지 않는다(같은 if 사슬)
//  W2  문이 서는 부팅이 처음 설정 주소(#/welcome)로 왔으면 그 주소를 버린다(홈 위에 모달)
//  W3  브라우저의 잠금(web-lock)은 워크스페이스를 전환해 온 부팅에도 선다 — 부팅이 읽은 계획을 그대로 쓴다(앱에는 모달이 없어 가릴 것이 없다)
//  W4  문이 서 있는 동안 자동 안내 카드 팝업은 건너뛴다 · 문이 풀리면 그때 띄운다
//  U1  ★ 모달에서 «브라우저에서 사용» 을 고른 처음 오는 사람 → 처음 설정(#/welcome). U2 그 밖 → 홈 그대로 + 안내 카드
//  W5  모달은 문이 설 때만 연다 · 잠금은 셸 뿌리의 inert 를 켜고 끈다(같은 값으로)
//  W6  앱에는 모달이 없다 — 앱 소개를 넘기는 콜백(onAppIntroDone)이 남아 있지 않다
//  W8  처음 설정(#/welcome) — 문 상태를 읽어, 앱 문 대상이면 가져오기 페이지(처음 설정 모드)를 세운다. 셸은 가져오기와 같다(사이드바 없음 · 레일은 가져오기에 켜진 채 잠긴다).
//      대상이 아니면 종전 처음 설정이 선다(같은 가지의 뒤쪽)
//  W8b ★ (#6065) 처음 설정도 셸을 민낯으로 만들지 않는다 — 평소 가져오기와 같은 화면이다(왼쪽 메뉴는 가져오기에 켜진다)
//  ── 처음 설정 = 가져오기 셸(2026-12-11 원준 실가입 신고 «[레일][사이드바][가져오기 창] · 레일은 홈 · 쓸데없는 사이드바 · 다른 곳 못 건드리게») ──
//  G1  ★ 그 화면이 서 있는 동안 처음 설정 주소의 활성 키는 가져오기(connect) — 레일이 가져오기에 켜진다. 다른 주소는 그대로
//  G2  ★ 같은 동안 처음 설정 주소의 사이드바 주인은 없음 — 셸이 사이드바 주인을 묻는 세 자리(탭 크롬 · 레일 · 폰 서랍)가 모두 같은 함수에 묻는다
//  G3  ★ 처음 설정 가지는 탭에 잠금(setupLock)을 적고, 그 탭이 앞이면 탭 크롬 · 레일을 다시 칠한다 · 화면을 받지 못했으면 푼다
//  G5  ★ 잠금은 지금 탭의 것 — 탭 크롬이 그 탭의 표식 · 주소로 켜고 끈다(다른 탭을 켜면 풀리고 돌아오면 다시 · 사이드바 주인을 묻기 전에)
//      (격리 리뷰 2026-12-11: 그린 쪽만 끄면 알림 · 딥링크로 다른 탭을 켰을 때 레일 · 탭 줄이 잠긴 채 남았다)
//  G6  ★ 탭을 닫으면 그 탭의 처음 설정 화면도 걷는다(가져오기 처음 설정이면 잠금도 풀린다)
//  G4  ★ 켜진 동안 레일 · 맨윗줄 · 탭 줄 · 폰 아래 탭 · 손잡이를 inert 로 잠그고 흐린다 · 처음 설정 유령 잠금을 푸는 길(setObGhost(false))이 이 잠금까지 풀지 않는다
//  H4  ★ 앱 문 화면은 뒤가 비치지 않는 전체 화면이다(덮개가 불투명 · 카드에 그림자 · 테두리 없음 — 2026-12-11 원준 «홈 위에 뒤 비치는 모달은 없앤다»)
//  W9  [가져오기](#/connect · #/connect/<칸>) — 가져오기 화면 하나가 그린다. 다른 화면으로 가면 걷는다. 칸만 바꾸는 이동 · 처음 설정 모드는 scripts/connect-entry.test.mjs 가 본다.
//      웹에서 넘어온 칸(?take=)은 한 번만 쓴다 — 주소에서 걷고 화면을 새로 세워 곧바로 시작한다
//  W9b AI 가 조작할 브라우저가 있는 화면인지 셸이 앱에 알린다(연결을 세션에 맡기는 길은 앱의 ui/drive.ts)
//  W7  앱 메뉴 «이 컴퓨터 설정…» → 설정 창의 그 칸(tab:'computer')
//  M1  설정 목록 — «내 컴퓨터» 는 늘(맨 끝) · «사용량» 은 매니지드에서만(계정 · 보안 뒤) (#5965 2026-12-09)
//  M2  두 칸은 처음 펼 때 묻는다(창을 열 때 묻지 않는다)
//  M3  창이 이미 떠 있는데 다른 칸을 지목받으면 그 칸으로 옮긴다 · 닫으면 그 손잡이를 놓는다 · 목록에 없는 칸을 지목받으면 프로필
//  H1  화면이 문 모달의 스타일을 싣는다
//  H2  문 모달의 클래스를 다른 스타일시트가 쓰지 않는다 · 화면 코드가 붙이는 모달 클래스는 모두 그 시트에 있다
//  (코어 창구 me_app_gate 와 계정 서버 읽기의 배선은 src/capabilities/delivery/app-gate-view.test.ts 의 K11 · K11b 가 잰다 — 여기서 다시 재지 않는다.)
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.SRC_ROOT || join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\s+\/\/ .*$/, "")).join("\n");

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.log(`FAIL ${name}${got === undefined ? "" : `\n     ${String(got).slice(0, 300)}`}`); } };

const MAIN = code(read("web/v2/main.ts"));
const ME = code(read("web/v2/me-modal.ts"));
const HTML = read("public/index.html");
ok(MAIN.length > 1000 && ME.length > 1000 && HTML.length > 1000, "W0 재는 소스를 읽었다(빈 글에 대고 통과하지 않는다)");

// ── 부팅 ──
const iPlan = MAIN.indexOf("await planAppGate()");
const iAuto = MAIN.indexOf("boot = '#/welcome'");
ok(iPlan > 0 && iAuto > 0 && iPlan < iAuto, "W1 ★ 문 상태를 처음 설정 자동 진입보다 먼저 읽는다", `plan@${iPlan} auto@${iAuto}`);
ok(/if \(gateMode !== 'none'\) \{[^\n]*\}\s*\n\s*else if \([^\n]*first_run === true[^\n]*\) \{\s*\n\s*boot = '#\/welcome';/.test(MAIN),
  "W1 ★ 문이 서면 처음 설정 자동 진입 가지를 타지 않는다(같은 if 사슬의 else)");
ok(/if \(gateMode !== 'none'\) \{ if \(boot && routeKey\(boot\) === 'raw:welcome'\) boot = null; \}/.test(MAIN),
  "W2 문이 서는 부팅이 처음 설정 주소로 왔으면 그 주소를 버린다");
ok(/const gateMode = gateBoot\.plan\.mode;/.test(MAIN) && !/app-intro/.test(MAIN),
  "W3 ★ 브라우저 잠금은 전환이어도 선다 — 부팅이 읽은 계획을 그대로 쓴다(앱 소개라는 갈래가 남아 있지 않다)");
ok(/\} else if \(gateMode === 'none'\) \{\s*\n\s*void maybeShowShareGuide\(\);/.test(MAIN), "W4 ★ 문이 서 있으면 자동 안내 카드 팝업을 건너뛴다");
const call = (MAIN.match(/if \(gateMode !== 'none'\) \{\s*\n\s*startAppGate\(\{[\s\S]*?\n\s*\}\);\s*\n\s*\}/) || [""])[0];
ok(call.length > 0 && (MAIN.match(/startAppGate\(/g) || []).length === 1, "W5 ★ 모달은 문이 설 때만 — 한 자리에서만 연다", (MAIN.match(/startAppGate\(/g) || []).length);
ok(/gate: gateBoot\.gate, plan: gateBoot\.plan,/.test(call), "W5 모달은 부팅이 읽은 그 상태 · 그 계획으로 선다");
ok(/lock: \(on\) => \{ root\?\.toggleAttribute\('inert', on\); root\?\.classList\.toggle\('apg-locked', on\); \}/.test(call), "W5 ★ 잠금은 셸 뿌리의 inert 를 같은 값으로 켜고 끈다");
{
  //  풀린 뒤 갈 곳 — «브라우저에서 사용» 을 고른 처음 오는 사람은 처음 설정으로, 나머지는 미뤄 둔 안내 카드.
  //  #6173 — 모달이 셸보다 먼저 서므로 갈 곳은 셸이 선 뒤(shellReady)에 정한다.
  const un = /onUnlock: \(why\) => \{ void Promise\.race\(\[shellReady, new Promise<void>\(\(r\) => setTimeout\(r, \d+\)\)\]\)\.then\(\(\) => \{([\s\S]*?)\n\s*\}\); \},/.exec(call);   // 셸이 끝내 서지 못하면 상한 뒤 정한다(리뷰)
  ok(!!un, "W4 문이 풀릴 때의 콜백이 까닭(why)을 받고, 셸이 선 뒤에 갈 곳을 정한다");
  const body = un ? un[1] : "";
  //  갈 곳의 판정은 순수 함수(unlockDest — 표는 app-gate-rules.test.mjs U1~U5)다. 여기서는 그 함수에 부팅의 사실을 그대로 넘기는지만 본다.
  ok(/const dest = unlockDest\(\{ why, firstRun: state\.me\?\.first_run === true, onboardingDone: onboardingDone\(\), hadBoot: gateHadBoot, wsSwitched \}\);/.test(body),
    "U1 ★ 풀린 뒤 갈 곳을 unlockDest 에 묻는다 — 까닭 · 처음 여부 · 주소에 갈 화면이 있었나 · 워크스페이스 전환을 넘긴다");
  ok(/if \(dest === 'welcome'\) \{ markWelcomeSeen\(\); location\.hash = '#\/welcome'; \}\s*\n\s*else void maybeShowShareGuide\(\);/.test(body),
    "U1 · U2 · W4 처음 설정이면 #/welcome 으로, 그 밖은 그 자리에 두고 미뤄 둔 안내 카드를 띄운다");
  //  U3 — «주소에 갈 화면이 있었나» 는 부팅이 갈 곳을 다 정한 뒤(이어 가던 대화까지 본 뒤) · 착지를 고르기 전에 한 번 적는다.
  { const iLock = MAIN.indexOf("const lockSid = obLockSid();"), iHad = MAIN.indexOf("const gateHadBoot = !!boot;"), iLand = MAIN.indexOf("const landing = routeKey(");
    ok(iLock > 0 && iHad > iLock && iLand > iHad && (MAIN.match(/const gateHadBoot = /g) || []).length === 1, "U3 ★ 주소에 갈 화면이 있었는지를 부팅 판정 뒤에 한 번 적어 둔다", [iLock, iHad, iLand]); }
  ok(/import \{ unlockDest \} from '\.\.\/lib\/app-gate-rules\.js';/.test(MAIN), "U1 판정 함수를 규칙 파일에서 가져온다");
}
ok(!/onAppIntroDone/.test(MAIN), "W6 ★ 앱에는 모달이 없다 — 앱 소개를 넘기는 콜백이 남아 있지 않다");

// ── #6173 반짝임 — 문이 설 부팅은 셸을 그리기 전에 덮고, 판정이 나오는 대로 모달을 세운다 ──
//  (2026-12-13 공동창업자 «동료 초대 뜨기 바로 전에 잠깐 워크스페이스 반짝». 덮개의 동작 자체는 app-gate-modal.test.mjs C 가 잰다.)
{
  const iHidden = MAIN.indexOf("root.hidden = false;");
  const iRelay = MAIN.indexOf("if (landing) { renderRelayLanding(root, landing, team); return; }");
  const iCover = MAIN.indexOf("coverAppGate();");
  const iFirstAwait = MAIN.indexOf("await ", iHidden);
  const iFirstPaint = MAIN.indexOf("root.replaceChildren(", iHidden);
  const iDraw = MAIN.indexOf("drawSide();", iHidden);
  ok(iCover > iRelay && iRelay > iHidden && (MAIN.match(/coverAppGate\(/g) || []).length === 1,
    "F1 ★ 덮개는 한 자리 — 셸 뿌리를 드러낸 뒤 · 돌아온 탭(릴레이 결과 화면)을 가른 뒤(그 화면은 덮지 않는다)", [iHidden, iRelay, iCover]);
  ok(iCover > 0 && iCover < iFirstAwait && iCover < iFirstPaint && iCover < iDraw,
    "F2 ★ 덮개는 셸을 그리기 전 · 부팅의 첫 기다림(await) 전에 동기로 깐다 — 첫 그림에 워크스페이스가 섞이지 않는다", [iCover, iFirstAwait, iFirstPaint, iDraw]);
  const iPlan = MAIN.indexOf("await planAppGate()"), iStart = MAIN.indexOf("startAppGate({"), iLoaded = MAIN.indexOf("const loaded = loadData();"), iActivate = MAIN.indexOf("tabsApi.activate(", iPlan);
  ok(iPlan > 0 && iStart > iPlan && iStart < iLoaded && iStart < iActivate,
    "F3 ★ 모달은 판정이 나오는 대로 선다 — 목록(loadData) · 첫 화면(탭 켜기)을 기다리지 않는다", [iPlan, iStart, iLoaded, iActivate]);
  const iUp = MAIN.indexOf("shellUp();"), iHash = MAIN.indexOf("window.addEventListener('hashchange', () => { histStamp(); void onHash(); });");
  ok(iUp > iHash && iHash > iStart && (MAIN.match(/shellUp\(\);/g) || []).length === 1,
    "F4 ★ 모달이 일찍 풀려도 갈 곳(주소 바꾸기)은 라우터가 듣기 시작한 뒤에 정한다", [iHash, iUp]);
}

// ── 처음 설정 = 가져오기 셸 ──
{
  const chrome = (MAIN.match(/function applyTabChrome\(tab: ShellTab\): void \{[\s\S]*?\n\}/) || [""])[0];
  //  잠글 때와 풀 때는 가져오기 앱이 정한다(desk.lock — scripts/connect-entry.test.mjs). 평소 주소(#/connect)라도 처음 설정이 남았으면 앱이 같은 잠금을 건다(원준 2026-12-11).
  const iWant = chrome.indexOf("const wantImport = !!tab.setupLock && (isWelcomeRoute(tab.route) || /^#\\/connect(?:[/?]|$)/.test(tab.route));");
  const iSet = chrome.indexOf("if (wantImport || obImport) setObImport(wantImport);");
  const iSide = chrome.indexOf("sideOwnerOfShell(tab.route)");
  ok(chrome.length > 500 && iWant > 0 && iSet > iWant && iSide > iSet,
    "G5 ★ 탭 크롬이 지금 탭의 표식 · 주소로 잠금을 켜고 끈다 — 사이드바 주인을 묻기 전에", [iWant, iSet, iSide]);
  const close = (MAIN.match(/onClose: \(tab\) => \{[\s\S]*?\n    \},/) || [""])[0];
  ok(/leaveAppScreen\(tab\.center\);/.test(close), "G6 ★ 탭을 닫으면 그 탭의 앱 화면을 걷는다(가져오기 처음 설정이면 앱이 잠금도 푼다)");
  ok(/lock: \(on\) => \{ if \(!!tab\.setupLock === on\) return; tab\.setupLock = on; if \(tabsApi\?\.current\(\) === tab\) \{ applyTabChrome\(tab\); drawRail\(\); \} \},/.test(MAIN),
    "G5b ★ 앱이 잠금을 바꾸면 그 탭이 앞일 때 탭 크롬 · 레일을 다시 칠한다");
}
ok(/function activeKeyOf\(route: string\): string \{ return obImport && isWelcomeRoute\(route\) \? 'connect' : activeKeyOfRoute\(route\); \}/.test(MAIN)
  && /const isWelcomeRoute = \(route: string\): boolean => routeKey\(route\) === 'raw:welcome';/.test(MAIN),
  "G1 ★ 가져오기 처음 설정이 서 있으면 처음 설정 주소의 활성 키는 가져오기 — 다른 주소는 종전 판정 그대로");
{
  const fn = (MAIN.match(/function sideOwnerOfShell\(route: string\)[^{]*\{[\s\S]*?\n\}/) || [""])[0];
  ok(/return obImport && isWelcomeRoute\(route\) \? 'none' : sideOwnerOfRoute\(route, sideKeyOf\(route\)\);/.test(fn), "G2 ★ 같은 동안 처음 설정 주소의 사이드바 주인은 없음");
  const direct = (MAIN.replace(fn, "").match(/sideOwnerOfRoute\(/g) || []).length;
  ok(direct === 0 && (MAIN.match(/sideOwnerOfShell\(/g) || []).length === 4,
    "G2 ★ 셸이 사이드바 주인을 묻는 세 자리(탭 크롬 · 레일 · 폰 서랍)가 모두 sideOwnerOfShell 에 묻는다", `direct=${direct}`);
}
{
  const fn = (MAIN.match(/function setObImport\(on: boolean\): void \{[\s\S]*?\n\}/) || [""])[0];
  ok(/obImport = on;/.test(fn) && /root\.classList\.toggle\('ob-import', on\);/.test(fn)
    && ["railEl", "':scope > .v2-topbar'", "':scope > .v2-mtabs'", "'.v2-tabs'", "':scope > .v2-split-x'"].every((x) => fn.includes(x))
    && /p\.toggleAttribute\('inert', on \|\| root\.classList\.contains\('ob-ghost'\)\)/.test(fn),
    "G4 ★ 켜진 동안 레일 · 맨윗줄 · 폰 아래 탭 · 탭 줄 · 손잡이를 inert 로 잠근다(끌 때 유령 잠금이 켜져 있으면 그대로 둔다)");
  ok(/p\.toggleAttribute\('inert', on \|\| obImport\);/.test((MAIN.match(/function setObGhost\(on: boolean\): void \{[\s\S]*?\n\}/) || [""])[0]),
    "G4 ★ 유령 잠금을 푸는 길이 가져오기 처음 설정의 잠금까지 풀지 않는다");
  const OBC = read("public/styles/41-onboarding.css");
  ok(/#v2-root\.ob-import > \.v2-rail, #v2-root\.ob-import > \.v2-topbar, #v2-root\.ob-import \.v2-tabs, #v2-root\.ob-import > \.v2-split-x \{\s*\n?\s*filter: blur\([^)]*\); opacity: \.45; pointer-events: none;/.test(OBC),
    "G4 잠긴 셸은 흐리게 보인다(누를 수 없는 것이 눈에도 보인다)");
  //  (원준 2026-12-24 «뒤 화면에 라이블리 가져오기 배경이 뜨는데 안 보이게») 팀 창이 펴진 동안에만(가져오기 화면의 data-cover) 흐린 셸까지 걷는다.
  const cover = (OBC.replace(/\/\*[\s\S]*?\*\//g, "").match(/#v2-root\.ob-import:has\(\.cnh\[data-cover="true"\]\)[^{]*\{[^}]*\}/g) || []).join("\n");
  ok(["> .v2-rail", "> .v2-topbar", ".v2-tabs", "> .v2-mtabs"].every((x) => cover.includes(x)) && /opacity: 0;/.test(cover), "G4c ★ 팀 창이 펴진 동안에는 흐린 레일 · 맨윗줄 · 탭 줄 · 폰 아래 탭이 비치지 않는다");
  const hubSrc = read("apps/builtin/connect/ui/app.ts");
  ok(/root\.dataset\.cover = [^;]*guided\(\)/.test(hubSrc) && /function guided\(\): boolean \{ return teamRun\(\) \|\| personalRun\(\); \}/.test(hubSrc), "G4c 그 표시는 온보딩 차례(팀 · 개인용)의 창에서만 켜진다");
}
{
  const wel = (MAIN.match(/\} else if \(page === 'welcome'\) \{[\s\S]*?\n    \} else if \(page === /) || [""])[0];
  ok(wel.length > 200, "W8 처음 설정 가지를 읽었다(빈 글에 대고 통과하지 않는다)", wel.length);
  const iDone = wel.indexOf("welcome_done === true"), iHub = wel.indexOf("openImport(tab, seq);");
  ok(iDone > 0 && iHub > iDone && /welcome_done === true\) \{\s*\n\s*tab\.route = '#\/';[\s\S]*?location\.replace\([\s\S]*?return;/.test(wel),
    "W8 ★ 끝낸 사람은 홈으로 보내고 처음 설정을 세우지 않는다(#6207)", `done@${iDone} hub@${iHub}`);
  ok(!/appGateOnce|renderOnboarding|gate\.state/.test(wel), "W8 ★ 문 상태로 화면을 가르지 않는다 — 처음 설정은 가져오기 화면 하나다(#6207)");
  ok(!/ob-bare/.test(wel), "W8 ★ 셸 안에 선다(민낯으로 만들지 않는다)");
  //  G3 — 앱 파일을 받기 전부터 잠근다(사이드바가 잠깐 서지 않게). 직접 켜는 자리는 없다(G5 가 켠다). 화면을 받지 못했으면 푼다.
  ok(/tab\.setupLock = true;\s*markActive\('connect'\);\s*if \(tabsApi\?\.current\(\) === tab\) \{ applyTabChrome\(tab\); drawRail\(\); \}\s*\n/.test(wel) && !/setObImport\(true\)/.test(MAIN),
    "G3 ★ 처음 설정 가지는 잠금을 적고, 그 탭이 앞이면 탭 크롬 · 레일을 다시 칠한다(잠금을 직접 켜지 않는다)");
  ok(/const openImport = [\s\S]{0,200}?openAppScreen\(tab\.center, 'connect', shell, \(\) => seq === tab\.seq\)\s*\.then\(\(\) => \{ if \(seq === tab\.seq && !appScreenUp\(tab\.center, 'connect'\)\) shell\.desk\?\.lock\(false\); \}\);/.test(MAIN),
    "G3b ★ 가져오기 화면을 받지 못했으면 잠금을 푼다(나갈 길이 없어지지 않게) — 처음 설정 주소도 평소 주소도 이 길로 연다");
  ok(/back: \(\) => tabsApi\?\.returnToSource\(tab\) \?\? false,/.test(MAIN), "G3c ★ 로그인한 뒤 온 자리로 돌아가는 길을 앱에 건넨다");
  const con = (MAIN.match(/\} else if \(page === 'connect'\) \{[\s\S]*?\n    \} else if \(page === /) || [""])[0];
  //  칸 이동 · take · login · helper 는 앱이 주소에서 읽는다(scripts/connect-entry.test.mjs).
  ok(/openImport\(tab, seq\);/.test(con), "W9 ★ 가져오기는 앱 화면이 그린다");
  ok(!/renderConnect\(|renderConnectApp\(|renderConnectData\(/.test(MAIN), "W9 셸이 옛 목록 · 상세를 직접 그리지 않는다(연결 화면이 부른다)");
  ok(/function canShowHelperBrowser\(\): boolean \{ return !SOLO && !EMBEDDED && hasBrowserSurface\(\); \}/.test(MAIN) && /helperBrowser: canShowHelperBrowser\(\),/.test(MAIN),
    "W9b ★ AI 가 조작할 브라우저가 있는 화면인지 앱에 알린다(없으면 앱이 세션에 맡기지 않는다)");
  ok(/leaveAppScreen\(tab\.center, page === 'agents' \? 'agent-record' : page === 'welcome' \? 'connect'\s*: isWikiListRoute\(tab\.route\) \? 'company-brain' : page\);/.test(MAIN), "W9 다른 화면으로 가면 연결 화면을 걷는다(처음 설정과 가져오기는 같은 앱이다)");
}
ok(/onOpenComputerSettings\(\(\) => openMeModal\(\{ tab: 'computer' \}\)\);/.test(MAIN), "W7 ★ 앱 메뉴 «이 컴퓨터 설정…» → 설정 창의 그 칸");

// ── 설정 창 ──
ok(/key: 'learn'.*hidden: true/.test(code(read("web/v2/apps.ts"))), "사용 가이드는 앱 목록에 나오지 않는다");
ok(/goTo\('#\/learn'\)[\s\S]*?ICONS.info[\s\S]*?'사용 가이드'[\s\S]*?goTo\('#\/system'\)[\s\S]*?'고급 설정'[\s\S]*?'로그아웃'/.test(ME), "프로필 하단은 사용 가이드, 고급 설정, 로그아웃 순이다");
const secFn = (ME.match(/function secList\(\): Sec\[\] \{[\s\S]*?\n\}/) || [""])[0];
ok(/\n  \}\n  out\.push\(COMPUTER_SEC\);\n  return out;/.test(secFn) && !/computerBridge/.test(secFn), "M1 ★ «내 컴퓨터» 는 늘 서고(웹에서도 — 목록 · 이름 · 연결 끊기) 목록의 맨 끝이다(#6702 — 뒤에 있던 고급 설정은 발치의 [전체 설정]이 됐다)");
ok(/if \(s\.key === 'account' && managed\(\)\) out\.push\(USAGE_SEC\);/.test(secFn), "M1 ★ «사용량» 은 매니지드에서만 · 계정 · 보안 바로 뒤");
ok(/const managed = \(\): boolean => !!\(state\.me[^\n]*\?\.workspace\?\.hub_url;/.test(ME), "M1 매니지드 판정은 hub_url");
ok(!/key: '(computer|usage)'/.test((ME.match(/const SECS: Sec\[\] = \[[\s\S]*?\n\];/) || [""])[0]) && /const SECS: Sec\[\] = \[/.test(ME), "M1 기본 목록(SECS)에는 둘 다 없다 — secList 가 끼운다");
ok(/const secs = secList\(\);/.test(ME) && !/\bSECS\.forEach\(/.test(ME), "M1 창은 그 목록(secList)으로 그린다");
ok(/\{ const pc = computerPane\(pane\); panes\.set\('computer', pc\.node\); lazy\.set\('computer', pc\.init\); \}/.test(ME),
  "M2 ★ «내 컴퓨터» 는 처음 펼 때 묻는다(lazy)");
ok(/if \(secs\.includes\(USAGE_SEC\)\) \{ const us = usagePane\(pane\); panes\.set\('usage', us\.node\); lazy\.set\('usage', us\.init\); \}/.test(ME),
  "M2 ★ «사용량» 도 처음 펼 때 묻는다 — 목록에 있을 때만 만든다");
ok(/if \(openBack\) \{ if \(opts\.tab && showOpen\) \{ showOpen\(opts\.tab\);[^\n]*\} return; \}/.test(ME), "M3 ★ 창이 떠 있는데 다른 칸을 지목받으면 그 칸으로 옮긴다(두 장을 띄우지 않는다)");
ok(/showOpen = \(k\) => \{ if \(panes\.has\(k\)\) show\(k\); \};/.test(ME), "M3 없는 칸으로는 옮기지 않는다");
ok(/openBack = null; showOpen = null;/.test(ME), "M3 닫으면 그 손잡이를 놓는다(닫힌 창을 움직이지 않는다)");
ok(/secs\.some\(\(x\) => x\.key === opts\.tab\) \? opts\.tab : 'profile'|secs\.find\(\(x\) => x\.key === opts\.tab\)[^\n]*'profile'/.test(ME), "M3 목록에 없는 칸을 지목받으면 프로필에서 연다");

// ── 화면 ──
ok(/<link rel="stylesheet" href="\.\/styles\/56-app-gate\.css">/.test(HTML), "H1 화면이 문 모달의 스타일을 싣는다");
{
  const G = read("public/styles/56-app-gate.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const back = (G.match(/^\.apg-back \{[^}]*\}/m) || [""])[0], card = (G.match(/^\.apg-card \{[^}]*\}/m) || [""])[0];
  ok(/position: fixed; inset: 0;/.test(back) && /background: var\(--bg\);/.test(back) && !/rgba|transparent/.test(back),
    "H4 ★ 앱 문은 화면 전체를 불투명하게 덮는다(뒤 화면이 비치지 않는다)", back);
  ok(card.length > 0 && !/box-shadow|border:/.test(card), "H4 ★ 전체 화면이라 카드에 그림자 · 테두리가 없다(떠 있는 창처럼 보이지 않는다)", card);
}
//  H2 — 모든 스타일시트는 한 화면에 같이 실린다. 문 모달의 클래스를 다른 시트가 쓰면 규칙이 서로 샌다
//   (실측 2026-12-07: 에이전트 화면의 `.ag-back{width:32px;height:32px}` 를 받아 모달 뿌리가 32×48 로 쪼그라들고, 뒤 화면만 잠겨 아무것도 못 눌렀다).
{
  //  모달이 «자기 것» 으로 쓰는 이름 = 시트 첫 규칙(뿌리 · 덮개)의 접두사로 시작하는 클래스. .btn 처럼 남의 부품을 꾸미는 합성 선택자는 제외한다.
  const GATE_CSS = read("public/styles/56-app-gate.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const rootCls = (GATE_CSS.match(/^\s*\.([a-zA-Z][\w]*-)[\w-]*\s*\{/m) || [])[1] || "";
  const classes = rootCls ? [...new Set([...GATE_CSS.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]))].filter((c) => c.startsWith(rootCls)) : [];
  let others = [];
  try { others = readdirSync(join(root, "public/styles")).filter((f) => f.endsWith(".css") && f !== "56-app-gate.css"); } catch { /* */ }
  const clash = [];
  for (const f of others) {
    const src = read(`public/styles/${f}`);
    for (const c of classes) if (new RegExp(`\\.${c.replace(/-/g, "\\-")}(?![\\w-])`).test(src)) clash.push(`${c}@${f}`);
  }
  ok(classes.length >= 5 && others.length >= 10, "H2 재는 시트를 읽었다(빈 목록에 대고 통과하지 않는다)", `${classes.length} classes · ${others.length} sheets`);
  ok(clash.length === 0, "H2 ★ 문 모달의 클래스를 다른 스타일시트가 쓰지 않는다(규칙이 서로 새지 않는다)", clash.join(", "));
  //  화면 코드가 붙이는 클래스는 그 시트에 있는 이름이다(이름만 바꾸고 한쪽을 빠뜨리면 모달이 맨몸으로 뜬다).
  const GATE_TS = code(read("web/v2/app-gate.ts"));
  //  W10 ★ 팀 온보딩을 시작한 본인은 이 화면을 세우지 않고 계정 서버의 앱 받기 창으로 간다 — 부팅은 답하지 않고 멈춘다(셸 · 처음 설정이 그려지지 않는다)
  ok(/const away = teamGateAway\(teamMe \? \{ \.\.\.gate, team: true \} : gate\);\s*if \(away\) return/.test(GATE_TS) && /if \(got\.away\) \{ leave\(got\.away\); return new Promise<never>\(/.test(GATE_TS) && /leave = \(u: string\): void => \{ location\.replace\(u\); \}/.test(GATE_TS)
    && GATE_TS.indexOf("if (got.away)") < GATE_TS.indexOf("if (got.plan.mode === 'none') dropAppGateCover()"), "W10 ★ 팀 온보딩의 본인은 앱 받기 창으로 보낸다 · 덮개를 걷기 전에");
  const used = rootCls ? [...new Set([...GATE_TS.matchAll(/[\s'"`.]([a-zA-Z][\w]*-[\w-]+)/g)].map((m) => m[1]).filter((c) => c.startsWith(rootCls)))] : [];
  const missing = used.filter((c) => !classes.includes(c));
  ok(used.length >= 5 && missing.length === 0, "H2 화면 코드가 붙이는 모달 클래스는 모두 그 시트에 있다", `used=${used.length} missing=${missing.join(",")}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
