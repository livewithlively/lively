// #4993 — AI 와 사람이 같이 쓰는 브라우저: 웹 쪽 **순수** 판정 표.
//
//  ① 탭 열쇠(v2/browser-tabs.js) — 탭 열쇠는 곧 웹 칸의 저장 열쇠다(panes-kit slotStoreKey: 첫 칸 `<세션>`, N번째 `<세션>#N`).
//     이 규칙이 어긋나면 AI 가 연 탭과 사람이 보는 웹 칸이 **서로 다른 탭**이 된다(같이 쓴다는 약속이 조용히 깨진다).
//  ② JS 실행 원문(lib/browser-page.js evalSource · callSource) — 사용자 코드는 문자열 평가(eval) 없이 원문에 끼운다.
//     많은 사이트가 CSP 로 unsafe-eval 을 막아(github 실측) 페이지 안에서 new Function 을 부르는 순간 막히기 때문이다.
//  ③ 호스트 판정(v2/browser-host-kit.js) — 실앱 끝단 확인(상민님 앱, 2026-10-25)에서 나온 셋:
//     이동 기다림(L — 늦게 온 앞 적재의 멈춤으로 끝나지 않는다) · 화면 찍기 시간 예산(C) · 스크롤 보내는 법(P — 숨은 창은 휠 대신 바로).
//     webview 는 가짜 사건 표적, 찍기·쉬기는 가짜 함수로 — 사건 순서와 시간만 재현한다.
//  DOM 이 있어야 하는 것(요소 읽기 · ref 좌표 · 양식 · 스크롤)은 Electron 실측 하네스로 검증했다(지식 lively-browser-ai-control-design-4993).
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
const eq = (got, want, name) => { assert.deepEqual(got, want, `${name}: ${JSON.stringify(want)} 여야 하는데 ${JSON.stringify(got)}`); pass++; console.log(`ok  ${name}`); };
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };

const { sessionOfKey, tabNoOfKey, keyOfTab, slotOfKey, dockScale } = await import(join(root, "public/app/v2/browser-tabs.js"));
const { evalSource, callSource } = await import(join(root, "public/app/lib/browser-page.js"));
const { loadAndWait, captureFrame, scrollPlan, hostErrorKind, PAUSED_MSG, NO_TAB_MSG, missingTabMsg, shotStuckMessage,
  dialogAnswer, describeDialog, dialogBlockedMessage, dialogHeadText, dialogHowTo, DialogBlockedError, dialogOpenedNote, dialogKeyAction,
  loadThroughDialogs, NAV_DIALOG_ROUNDS } = await import(join(root, "public/app/v2/browser-host-kit.js"));
const { BrowserRevealHub, BROWSER_REVEAL_REPLAY_MS, browserRevealSlot } = await import(join(root, "public/app/lib/browser-reveal.js"));
const { handoffReplay, handoffWakeText, handoffByHuman, handoffShouldWake, HANDOFF_WAKE_FAIL, HANDOFF_REPLAY_MS, HANDOFF_WAKE_MS } = await import(join(root, "public/app/v2/browser-host-kit.js"));

// ── ST. 사람 차례에는 «새 창 → 같은 탭» 고리를 끈다(#5999 · 운영 실측 2026-12-13 — 피그마의 구글 로그인) ──
//  ST1 ★ 시한 — 사람에게 넘긴 동안은 0 · 아니면 AI 가 마지막으로 쓴 때 + 따뜻한 시간(aiAt 0 이면 지금부터)
//  ST2 ★ 고리 — 시한 안이면 새 탭(기능 없는 window.open)을 같은 탭으로 옮기고 · 시한 0 이면 원래 window.open 으로 넘긴다
//  ST5 ★ (#6584 · 2026-12-28 QA) 창 기능을 준 팝업은 AI 차례에도 옮기지 않는다 — 로그인 화면이 뜬 뒤 AI 가 넘기기 전에 사람이 먼저 눌러도 opener 가 산다.
//      열렸는지(opened · blocked)는 pagePopupSince 로 AI 에게 알린다
//  ST3 고리는 멱등 — 두 번째로 걸면 시한만 바뀐다(다시 감싸지 않는다)
//  ST4 ★ 배선 — 넘김을 걸 때 고리를 다시 걸고(꺼짐) · 고리의 시한은 sameTabUntil(…, 넘김 중인가, …)
{
  const { sameTabUntil, pageSameTab, pagePopupSince } = await import(join(root, "public/app/lib/browser-page.js"));
  assert.equal(sameTabUntil(1_000, true, 5_000, 60_000), 0, "★ ST1 사람 차례인데 고리가 켜져 있다 — 팝업 로그인이 같은 탭으로 옮겨져 끝나지 않는다");
  assert.equal(sameTabUntil(1_000, false, 5_000, 60_000), 61_000, "ST1 AI 차례의 시한");
  assert.equal(sameTabUntil(0, false, 5_000, 60_000), 65_000, "ST1 AI 가 쓴 적 없으면 지금부터");
  assert.equal(sameTabUntil(0, true, 5_000, 60_000), 0, "ST1 사람 차례는 늘 0");
  const saved = { window: globalThis.window, document: globalThis.document, location: globalThis.location };
  try {
    const opened = [];
    const win = { open: (...a) => { opened.push(a); return "popup"; } };
    globalThis.window = win; globalThis.document = { addEventListener() {} }; globalThis.location = { href: "https://www.figma.test/login" };
    assert.equal(pageSameTab(Date.now() + 60_000), true, "ST3 처음 걸면 true");
    const r1 = win.open("https://docs.test/next", "_blank");
    assert.equal(globalThis.location.href, "https://docs.test/next", "ST2 대조 — AI 차례엔 새 탭이 같은 탭으로 온다");
    assert.equal(opened.length, 0); assert.equal(r1, win);
    globalThis.location.href = "https://www.figma.test/login";
    const t5 = Date.now();
    assert.equal(pagePopupSince(t5), "", "ST5 연 적이 없으면 빈 값");
    assert.equal(win.open("https://accounts.google.test/o/oauth2?x=0", "_blank", "width=500,height=600"), "popup", "★ ST5 AI 차례의 팝업이 원래 window.open 으로 가지 않는다");
    assert.equal(globalThis.location.href, "https://www.figma.test/login", "★ ST5 AI 차례에 로그인 팝업이 같은 탭으로 옮겨졌다 — 로그인 결과를 받을 페이지가 사라진다");
    assert.equal(pagePopupSince(t5), "opened"); assert.equal(pagePopupSince(Date.now() + 5_000), "", "ST5 앞서 연 것을 이번 누르기의 것으로 세지 않는다");
    opened.length = 0;
    globalThis.location.href = "https://www.figma.test/login";
    assert.equal(pageSameTab(0), false, "ST3 두 번째는 다시 감싸지 않는다");
    const r2 = win.open("https://accounts.google.test/o/oauth2?x=1", "_blank", "width=500,height=600");
    assert.equal(globalThis.location.href, "https://www.figma.test/login", "★ ST2 사람 차례인데 팝업이 같은 탭으로 옮겨졌다(원래 페이지가 사라져 로그인 결과를 받을 곳이 없다)");
    assert.deepEqual(opened, [["https://accounts.google.test/o/oauth2?x=1", "_blank", "width=500,height=600"]], "ST2 원래 window.open 으로 그대로 넘긴다");
    assert.equal(r2, "popup");
    pageSameTab(Date.now() + 60_000);
    win.open("https://b.test/", "_blank");
    assert.equal(globalThis.location.href, "https://b.test/", "ST3 시한을 다시 주면 고리가 다시 산다"); assert.equal(opened.length, 1);
  } finally { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete globalThis[k]; else globalThis[k] = saved[k]; } }
  const tabsTs = readFileSync(join(root, "web/v2/browser-tabs.ts"), "utf8");
  const req = /export function requestHandoff\([\s\S]*?\n\}/.exec(tabsTs)?.[0] ?? "";
  assert.match(req, /t\.handoff = \{ message, resolve \};[\s\S]{0,260}?if \(t\.isReady\) void sameTab\(t\);/, "★ ST4 넘김을 걸 때 고리를 끄지 않는다(지금 떠 있는 페이지의 고리가 켜진 채 남는다)");
  assert.match(tabsTs, /callSource\(pageSameTab, sameTabUntil\(t\.aiAt, !!t\.handoff, Date\.now\(\), AI_WARM_MS\)\)/, "ST4 고리의 시한이 넘김 여부를 보지 않는다");
  ok(true, "ST 사람 차례의 팝업 — 시한 · 고리 동작 · 멱등 · 배선");
}

// ── LL. 로그인이 끝난 것을 알아본다(#6584) — 넘길 때 로그인 화면이었고 지금은 같은 사이트의 로그인 아닌 화면일 때만 ──
{
  const { isAuthPage, leftLogin, samePrimed } = await import(join(root, "public/app/v2/browser-host-kit.js"));
  const F = "https://www.figma.com/login", FILES = "https://www.figma.com/files/team/1/recents-and-sharing?fuid=2";
  for (const u of [F, "https://accounts.google.com/signin/oauth/legacy/consent?x=1", "https://github.com/login/oauth/authorize", "https://github.com/sessions/two-factor/app", "https://slack.com/signin", "https://slack.com/workspace-signin", "https://slack.com/oauth/v2/authorize", "https://www.figma.com/finish_google_sso",
    "https://gitlab.com/users/sign_in", "https://app.clickup.com/login", "https://www.zotero.org/user/login/", "https://supabase.com/dashboard/sign-in?returnTo=x", "https://claude.ai/login?returnTo=x", "https://auth.openai.com/log-in", "https://signin.aws.amazon.com/oauth"])
    assert.equal(isAuthPage(u), true, "LL1 로그인 화면으로 보지 않는다: " + u);
  for (const u of [FILES, "https://www.figma.com/settings", "https://app.clickup.com/123/settings/apps", "https://www.zotero.org/settings/keys/new", "https://x.test/authors/1", "https://x.test/blog/design", "", "about:blank"])
    assert.equal(isAuthPage(u), false, "LL2 로그인 화면이 아닌데 그렇다고 한다: " + u);
  assert.equal(leftLogin(F, FILES), true, "★ LL3 로그인을 마쳤는데 모른다");
  assert.equal(leftLogin(F, "https://accounts.google.com/v3/signin"), false, "★ LL4 구글 화면으로 간 것을 끝으로 본다");
  assert.equal(leftLogin(F, "https://www.figma.com/login/2fa"), false, "★ LL5 2단계 인증을 끝으로 본다");
  assert.equal(leftLogin(F, "https://help.test/article"), false, "LL6 다른 사이트로 간 것을 끝으로 본다");
  assert.equal(leftLogin(F, ""), false, "★ LL7 빈 화면을 끝으로 본다"); assert.equal(leftLogin(F, "https://www.figma.com/"), false, "LL7 첫 화면은 모른다");
  assert.equal(leftLogin("https://www.notion.so/install-integration", "https://www.notion.so/home"), false, "★ LL8 고르는 화면의 부탁을 저절로 끝낸다");
  //  LL9 ★ 로그인만 다른 사이트에서 하는 앱 — AI 가 연 주소의 사이트로 돌아오면 끝(구글 클라우드 · AWS 의 리전 주소 · ChatGPT). 꼬리만 닮은 도메인 · 로그인 화면 · 첫 화면은 아니다.
  const GS = "https://accounts.google.com/v3/signin", GC = "https://console.cloud.google.com/sql/instances", AW = "https://console.aws.amazon.com/rds/home#databases:";
  assert.equal(leftLogin(GS, GC + "?project=a", GC), true, "★ LL9 구글 클라우드"); assert.equal(leftLogin(GS, GC), false, "연 주소를 모르면 판정하지 않는다");
  assert.equal(leftLogin("https://ap-northeast-2.signin.aws.amazon.com/oauth?x=1", "https://ap-northeast-2.console.aws.amazon.com/rds/home?region=ap-northeast-2", AW), true, "★ LL9 AWS 리전");
  assert.equal(leftLogin("https://auth.openai.com/log-in", "https://chatgpt.com/apps/gmail/connector_1", "https://chatgpt.com/apps/gmail/connector_1"), true, "★ LL9 ChatGPT");
  assert.equal(leftLogin(GS, "https://evilconsole.cloud.google.com.test/a", GC), false); assert.equal(leftLogin(GS, "https://xconsole.cloud.google.com/a", GC), false); assert.equal(leftLogin(GS, "https://claude.ai/login", "https://claude.ai/customize/connectors"), false);
  assert.equal(leftLogin(GS, "https://x.test/a", "about:blank"), false);
  //  SP ★ 미리 연 주소를 AI 가 다시 여나 — 같은 주소 · 물음표 뒤만 다름(로그인 중 · 로그인 뒤) · 다른 화면 · 비운 탭
  const P = "https://gitlab.com/-/pat?scopes=read_api", W = "https://gitlab.com/-/pat?scopes=read_api,read_repository", L = "https://gitlab.com/users/sign_in";
  assert.deepEqual([samePrimed(P, P, P), samePrimed(P, W, L), samePrimed(P, W, P), samePrimed(P, "https://gitlab.com/x", L), samePrimed(P, P, ""), samePrimed("", P, L), samePrimed(P, "https://git.acme.com/-/pat", L)], [true, true, false, false, false, false, false], "★ SP");
  ok(true, "LL 로그인 화면을 벗어난 것 — 같은 사이트 · 2단계 · 구글 · 빈 화면 · 고르는 화면");
}

// ── BL. «빈 화면으로»(#5999 · 운영 실측 2026-12-13) — AI 가 `about:blank` 을 열면 탭을 비운다. 구글 검색이 열리면 안 된다 ──
//  BL1 ★ about:blank 판정 — 앞뒤 공백 · 대소문자 무시 · 그 밖의 about: · 빈 값 · 주소 · 검색어는 아니다
//  BL2 대조 — 주소 정규화는 about:blank 을 검색어로 읽는다(그래서 이동이 이 판정을 먼저 봐야 한다)
//  BL3 ★ 배선 — 이동(opNavigate)은 빈 화면이면 정규화 전에 탭을 비우고 · 새 탭은 주소 없이 연다
{
  const { isBlankUrl } = await import(join(root, "public/app/v2/browser-host-kit.js"));
  const { normWebUrl } = await import(join(root, "public/app/v2/web-url.js"));
  for (const v of ["about:blank", " about:blank ", "ABOUT:BLANK", "About:Blank\n"]) assert.equal(isBlankUrl(v), true, `★ BL1 빈 화면을 못 알아본다: ${JSON.stringify(v)}`);
  for (const v of ["", null, undefined, "about:config", "about:blank#x", "about:blank?x", "https://about:blank", "blank", "about blank", 0]) assert.equal(isBlankUrl(v), false, `BL1 빈 화면이 아닌데 그렇다고 한다: ${JSON.stringify(v)}`);
  assert.match(normWebUrl("about:blank", "https://gw.example"), /^https:\/\/www\.google\.com\/search\?q=about/, "BL2 대조가 무너졌다 — 정규화가 about:blank 을 어떻게 읽는지 달라졌다(이 시험의 전제를 다시 볼 것)");
  const hostSrc = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  const nav = /async function opNavigate\([\s\S]*?\n\}/.exec(hostSrc)?.[0] ?? "";
  assert.match(nav, /if \(a\.url && isBlankUrl\(a\.url\)\) \{[\s\S]{0,260}?blankTab\(t\);\s*\} else if \(a\.url\) \{\s*const u = normWebUrl\(/, "★ BL3 이동이 빈 화면을 정규화에 넣는다(«about:blank» 를 찾는 구글 검색이 열린다)");
  assert.match(hostSrc, /const u = a\.url && !isBlankUrl\(a\.url\) \? normWebUrl\(String\(a\.url\)\) : '';/, "BL3 새 탭이 빈 화면을 검색으로 연다");
  ok(true, "BL «빈 화면으로» — 판정 · 정규화 대조 · 이동과 새 탭의 배선");
}


// ── HT. 사람이 이 컴퓨터를 만진 시각(#5999 · 상민 2026-12-15 «사람이 마지막으로 쓴 컴퓨터에 띄워줘야») ──────────────
//  게이트웨이는 새 세션의 브라우저를 사람이 가장 최근에 실제로 만진 컴퓨터로 보낸다(src/browser/relay.test.ts 머리 표). 그 시각을 재는 쪽의 표:
//  HT1 ★ 처음엔 모른다(0) — 서버에 붙음 · 탭 바뀜 · 초점 잃음 · 보이게 됨 같은 사건은 시각을 만들지도 올리지도 않는다
//  HT2 ★ 사람의 입력(input) · 창에 초점이 옴(focus) → 지금
//  HT3 ★ AI 가 웹 칸을 누른 직후의 창 초점은 사람이 준 것이 아니다 — 경계: 누른 바로 그때 · 한도 1ms 전은 그대로, 정확히 한도면 친다 · 그 틈에도 입력은 친다
//  HT4   시각은 뒤로 가지 않는다 · 지금이 못 쓰는 값이면 그대로 · AI 가 누른 적 없거나(0) 누른 시각이 지금보다 뒤면 초점을 친다 · 앞 값이 못 쓰는 값이면 모름으로 본다
//  HT5 ★ 상태 보고 칸 — 만진 적이 없으면(0 · 음수 · 수가 아님) active_at 을 싣지 않고, 있으면 그 값
//  HT6 ★ 배선 — 페이지가 실린 시각으로 시작하지 않는다 · 붙음/보임/초점 잃음은 상태만 보고 · 초점과 입력만 만짐으로 · 보고는 HT5 의 칸으로 · 누르기가 AI 시각을 적는다
{
  const { humanTouchAt, activeAtField, AI_FOCUS_ECHO_MS } = await import(join(root, "public/app/v2/browser-host-kit.js"));
  const T = 1_790_000_000_000;
  for (const ev of ["attach", "tabs", "blur", "visible", "hidden", "computer", "", "FOCUS", "Input"]) {
    eq(humanTouchAt(0, ev, T, 0), 0, `HT1 ★ «${ev}» 는 만진 것이 아니다(모름 그대로)`);
    eq(humanTouchAt(T - 5_000, ev, T, 0), T - 5_000, `HT1 ★ «${ev}» 는 만진 시각을 올리지 않는다`);
  }
  eq([humanTouchAt(0, "input", T, 0), humanTouchAt(0, "focus", T, 0), humanTouchAt(T - 9, "input", T, 0), humanTouchAt(T - 9, "focus", T, 0)], [T, T, T, T], "HT2 ★ 입력 · 창 초점은 지금으로");
  eq([humanTouchAt(T - 60_000, "focus", T, T), humanTouchAt(T - 60_000, "focus", T, T - 1), humanTouchAt(T - 60_000, "focus", T, T - (AI_FOCUS_ECHO_MS - 1))], [T - 60_000, T - 60_000, T - 60_000], "HT3 ★ AI 가 누른 직후의 창 초점은 만진 것이 아니다");
  eq(humanTouchAt(0, "focus", T, T - 100), 0, "HT3 ★ 만진 적 없는 화면이 AI 의 누르기로 «만짐» 이 되지 않는다");
  eq(humanTouchAt(T - 60_000, "focus", T, T - AI_FOCUS_ECHO_MS), T, "HT3 ★ 정확히 한도가 지나면 창 초점을 친다");
  eq(humanTouchAt(T - 60_000, "input", T, T - 1), T, "HT3 ★ AI 가 누른 직후라도 사람의 입력은 친다");
  ok(AI_FOCUS_ECHO_MS >= 1_000 && AI_FOCUS_ECHO_MS <= 10_000, "HT3 한도는 무거운 페이지의 늦은 초점(0.3초 꼬리 너머)을 덮고, 사람의 초점을 오래 가리지 않는다");
  eq([humanTouchAt(T, "input", T - 500, 0), humanTouchAt(T, "focus", T - 500, 0)], [T, T], "HT4 시각은 뒤로 가지 않는다");
  eq([humanTouchAt(T, "input", NaN, 0), humanTouchAt(T, "input", 0, 0), humanTouchAt(0, "focus", -1, 0), humanTouchAt(0, "input", Infinity, 0)], [T, T, 0, 0], "HT4 지금이 못 쓰는 값이면 그대로");
  eq([humanTouchAt(0, "focus", T, 0), humanTouchAt(0, "focus", T, T + 5_000)], [T, T], "HT4 AI 가 누른 적 없거나 누른 시각이 지금보다 뒤면 초점을 친다");
  eq([humanTouchAt(NaN, "blur", T, 0), humanTouchAt(-3, "blur", T, 0), humanTouchAt(undefined, "tabs", T, 0), humanTouchAt(NaN, "input", T, 0)], [0, 0, 0, T], "HT4 앞 값이 못 쓰는 값이면 모름으로 본다");
  eq([activeAtField(0), activeAtField(-1), activeAtField(NaN), activeAtField(undefined), activeAtField(Infinity)], [{}, {}, {}, {}, {}], "HT5 ★ 만진 적이 없으면 active_at 을 싣지 않는다");
  eq([activeAtField(T), activeAtField(1)], [{ active_at: T }, { active_at: 1 }], "HT5 ★ 만졌으면 그 시각을 싣는다");
  //  배선 — 주석을 걷어 낸 코드에서 본다(주석의 옛 글에 걸리지 않게).
  const code = ts.transpileModule(readFileSync(join(root, "web/v2/browser-host.ts"), "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true } }).outputText;
  ok(/let lastActive = 0;/.test(code) && !/lastActive = Date\.now\(\)/.test(code), "HT6 ★ 만진 시각은 «모름»(0)으로 시작한다 — 페이지가 실린 시각 · 아무 사건의 지금으로 정하지 않는다");
  ok(!/scheduleState\([^)\s]/.test(code), "HT6 ★ 상태 보고는 «만짐» 을 겸하지 않는다(scheduleState 에 인자 없음 — 붙음 · 보임이 만진 것으로 세어지지 않는다)");
  ok(/lastActive = humanTouchAt\(lastActive, ev, Date\.now\(\), aiPressAt\);/.test(code), "HT6 ★ 만진 시각은 판정 함수(humanTouchAt)로만 고친다");
  ok(/addEventListener\('focus', \(\) => touched\('focus'\)\)/.test(code), "HT6 ★ 창 초점은 만짐으로 이어진다");
  ok(/touched\('input'\)/.test(code) && (code.match(/touched\('(?:focus|input)'\)/g) || []).length === 2, "HT6 ★ 만짐은 창 초점 하나 · 사람 입력 하나뿐이다");
  ok(/addEventListener\('blur', \(\) => scheduleState\(\)\)/.test(code) && /addEventListener\('visibilitychange', \(\) => scheduleState\(\)\)/.test(code), "HT6 ★ 초점 잃음 · 보이게 됨은 상태 보고만 한다");
  ok(/\.\.\.activeAtField\(lastActive\)/.test(code) && !/active_at: lastActive/.test(code), "HT6 ★ 상태 보고는 만진 적이 있을 때만 active_at 을 싣는다");
  ok(/aiPressAt = Date\.now\(\);[\s\S]{0,200}?await fn\(\);[\s\S]{0,200}?aiPressAt = Date\.now\(\);/.test(code), "HT6 ★ AI 의 누르기가 앞뒤로 시각을 적는다");
}

// ── ⓗ 사람에게 넘기기의 답(#5999 · 2026-12-12 리니어 실측) ───────────────────────────────
//  넘기기 기다림을 모든 하네스에서 50초씩 나눈다 · 나눠 기다리던 틈에 온 답은 같은 부탁을 다시 부른 AI 에게 준다 ·
//  아무 AI 도 안 가져가면 세션에 말을 넣어 깨운다(AI 가 기다리다 떠난 뒤 [완료]를 눌러도 멈추지 않게).
{
  const A = { message: "리니어에 로그인해 주세요. 끝나면 [완료]를 눌러 주세요.", at: 1000, r: { done: true } };
  eq(handoffReplay(A, A.message, 1000 + 5000), { done: true }, "H1 ★ 같은 부탁을 다시 부르면 이미 온 답을 준다(새 단추를 띄우지 않는다)");
  eq(handoffReplay(A, "2단계 인증 번호를 넣어 주세요.", 1000 + 5000), null, "H2 ★ 다른 부탁이면 답을 주지 않는다(새 단추를 띄워야 한다)");
  eq(handoffReplay(A, A.message, 1000 + HANDOFF_REPLAY_MS), { done: true }, "H3 정확히 다시 줄 수 있는 시간까지는 준다");
  eq(handoffReplay(A, A.message, 1000 + HANDOFF_REPLAY_MS + 1), null, "H3 그보다 오래된 답은 버린다");
  eq([handoffReplay(null, A.message, 2000), handoffReplay(undefined, A.message, 2000), handoffReplay(A, A.message, 999)], [null, null, null], "H4 답이 없거나 시계가 거꾸로면 없다");
  eq(handoffReplay({ ...A, r: { done: false, declined: true } }, A.message, 2000), { done: false, declined: true }, "H5 [못 해요]도 그대로 준다");
  ok(/\[완료\]를 눌렀어요/.test(handoffWakeText({ done: true })) && /이어서/.test(handoffWakeText({ done: true })), "H6 [완료]면 «마쳤으니 이어서» 로 깨운다");
  ok(/\[못 해요\]를 눌렀어요/.test(handoffWakeText({ done: false, declined: true })) && /건너뛰/.test(handoffWakeText({ done: false, declined: true })), "H7 [못 해요]면 다른 방법이나 건너뛰기를 부탁한다");
  ok(!/[A-Za-z]{3,}/.test(handoffWakeText({ done: true }) + handoffWakeText({ done: false })), "H8 깨우는 말에 영어 낱말이 없다");
  ok(HANDOFF_WAKE_MS >= 3000 && HANDOFF_WAKE_MS < 50000, "H9 깨우기는 다음 나눔 호출(50초)보다 빨리, 몇 초는 기다린 뒤");
  //  배선 — 호스트가 그 판정을 쓰고, 답을 아무도 안 가져가면 세션의 prompt 문으로 넣는다 · 기다리는 호출 수를 센다.
  const host = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  const op = host.slice(host.indexOf("async function opHandoff("), host.indexOf("/** 사람에게 알린다"));
  ok(/const again = handoffReplay\(handoffAnswers\.get\(t\.key\), msg, Date\.now\(\)\);/.test(op) && op.indexOf("handoffReplay(") < op.indexOf("requestHandoff("), "H10 ★ 새 단추를 띄우기 전에 받은 답부터 본다");
  ok(/hostPost\('\/api\/ui\/terminal\/sessions\/' \+ encodeURIComponent\(S\) \+ '\/prompt', \{ text: handoffWakeText\(ans\.r\) \}\)/.test(op), "H11 ★ 아무도 안 가져간 답은 그 세션에 말로 넣는다");
  //  격리 리뷰(2026-12-12) — 사람이 누른 답만 답이다 · 새 부탁이 떠 있으면 옛 답으로 깨우지 않는다 · 못 넣으면 사람에게 알린다.
  eq([handoffByHuman({ done: true, byHuman: true }), handoffByHuman({ done: false, declined: true, byHuman: true })], [true, true], "H14 사람이 누른 [완료]·[못 해요]는 답이다");
  eq([handoffByHuman({ done: false, declined: true }), handoffByHuman(null), handoffByHuman(undefined), handoffByHuman({ byHuman: "yes" })], [false, false, false, false], "H14 ★ 탭이 닫혀 끝난 부탁(byHuman 없음)은 사람의 답이 아니다");
  eq(handoffShouldWake({ stillMine: true, newRequestUp: false, waiters: 0 }), true, "H15 답이 남았고 새 부탁도 기다리는 호출도 없으면 깨운다");
  eq([handoffShouldWake({ stillMine: false, newRequestUp: false, waiters: 0 }), handoffShouldWake({ stillMine: true, newRequestUp: true, waiters: 0 }), handoffShouldWake({ stillMine: true, newRequestUp: false, waiters: 1 })],
    [false, false, false], "H15 ★ 이미 가져갔거나 · 새 부탁이 떠 있거나 · 기다리는 호출이 있으면 깨우지 않는다");
  ok(/if \(!handoffByHuman\(r\)\) return;/.test(op) && op.indexOf("if (!handoffByHuman(r)) return;") < op.indexOf("handoffAnswers.set(t.key, ans)"), "H16 ★ 사람의 답이 아니면 적지도 깨우지도 않는다");
  ok(/handoffShouldWake\(\{ stillMine, newRequestUp: !!t\.handoff, waiters: handoffWaiters\.get\(t\.key\) \?\? 0 \}\)/.test(op), "H16 ★ 깨우기 직전에 새 부탁 · 기다리는 호출을 다시 본다");
  ok(/toast\(HANDOFF_WAKE_FAIL\)/.test(op) && /전하지 못했습니다/.test(HANDOFF_WAKE_FAIL) && !/[A-Za-z]{3,}/.test(HANDOFF_WAKE_FAIL.replace("AI", "")), "H17 못 넣으면 사람에게 한국어로 알린다");
  const tabsSrc = readFileSync(join(root, "web/v2/browser-tabs.ts"), "utf8");
  const ans = tabsSrc.slice(tabsSrc.indexOf("export function answerHandoff("), tabsSrc.indexOf("export function cancelHandoff("));
  ok(/\{ done: true, byHuman: true \}/.test(ans) && /\{ done: false, declined: true, byHuman: true, \.\.\.told \}/.test(ans), "H18 ★ 사람이 누른 답에만 byHuman 이 붙는다(answerHandoff — [못 해요] 는 까닭을 덧붙인다)");
  ok((tabsSrc.match(/byHuman: true/g) || []).length === 2, "H18 탭 닫힘 · 비움 경로는 byHuman 을 붙이지 않는다");
  ok(/if \(\(handoffWaiters\.get\(t\.key\) \?\? 0\) > 0\) return;/.test(op) && /handoffWaiters\.set\(t\.key, \(handoffWaiters\.get\(t\.key\) \?\? 0\) \+ 1\);/.test(op), "H12 기다리는 AI 가 있으면 깨우지 않는다(호출 수를 센다)");
  // ── WY. [못 해요] 의 까닭(#6509 · 상민 2026-12-17 «못해요 누르니까 유저가 무슨 문제 겪는지 확인도 안 하고 그냥 끝내버리는 게 맞냐») ──
  //  사양: [못 해요] 를 누른 사람이 무엇이 막혔는지 고른다(계정 없음 · 비밀번호 모름 · 화면 이상 · 다음에 · 직접 적기). 그 까닭이 AI 에게 간다 —
  //   넘기기 결과(declined + reason · why · note)로도, 깨우는 말로도. AI 는 까닭에 맞는 다른 길을 먼저 찾고, «다음에» 면 묻지 않고 건너뛴다.
  //   까닭이 없으면(옛 화면) AI 에게 «무엇이 막혔는지 먼저 물어보라» 고 한다 — 묻지도 않고 끝내지 않게.
  //  엣지 표:
  //   WY1 까닭 값 — 아는 다섯만 · 모르는 값/빈 값/숫자는 null
  //   WY2 적은 말 — 앞뒤 공백 · 줄바꿈을 한 칸으로 · 겹화살괄호를 걷는다 · 300자에서 자른다
  //   WY3 사람 말 — 다섯 까닭 · 직접 적은 말(있음/없음) · 까닭+말 · 까닭 없음
  //   WY4 ★ 결과 칸 — [못 해요]+까닭 → declined·reason·why(+note) / 까닭 없음 · 모르는 까닭 → declined 만(종전 모양) / [완료] · 거절 아님 → 없음
  //   WY5 ★ 깨우는 말 — 다음에 → 건너뛰기만(다른 방법을 찾으라 하지 않는다) / 그 밖 → 까닭 + 다른 방법 먼저 / 직접 적음 → 그 말 / 까닭 없음 → 먼저 묻기 / 한국어만
  //   WY6 다시 부른 AI 에게 주는 답(replay)에도 까닭이 그대로 간다
  //   WY7 ★ 배선(호스트) — 두 돌려주기 자리가 handoffDeclineFields 를 쓰고, 적어 두는 답과 전하지 못한 답에 까닭이 실린다
  //   WY8 ★ 배선(탭) — 사람의 답에 까닭을 싣고(모르는 까닭은 버린다) 탭 사건에도 답을 싣는다
  {
    const kit = await import(join(root, "public/app/v2/browser-host-kit.js"));
    const { handoffReasonOf, handoffNoteOf, handoffWhyText, handoffDeclineFields, HANDOFF_REASONS, HANDOFF_NOTE_MAX, HANDOFF_WHY_ASK } = kit;
    eq(["no_account", "forgot", "broken", "later", "other"].map(handoffReasonOf), ["no_account", "forgot", "broken", "later", "other"], "WY1 아는 까닭은 그대로");
    eq(["", "x", "LATER", null, undefined, 1, {}].map(handoffReasonOf), [null, null, null, null, null, null, null], "WY1 모르는 값은 null");
    eq(handoffNoteOf("  회사 SSO 로만\n 들어가요  "), "회사 SSO 로만 들어가요", "WY2 공백 · 줄바꿈 정리");
    eq(handoffNoteOf("«따옴» 말"), "따옴 말", "WY2 겹화살괄호를 걷는다(인용이 한 줄 안에서 끝나게)");
    eq([handoffNoteOf("가".repeat(HANDOFF_NOTE_MAX + 50)).length, handoffNoteOf(null), handoffNoteOf(undefined)], [HANDOFF_NOTE_MAX, "", ""], "WY2 길이 · 빈 값");
    eq(HANDOFF_REASONS.map((r) => r.id + ":" + r.label), ["no_account:계정이 없어요", "forgot:비밀번호를 몰라요", "broken:화면이 이상해요", "later:다음에 할게요"], "WY3 고르기 넷(화면 순서) — 직접 적기는 따로");
    eq(HANDOFF_REASONS.map((r) => handoffWhyText(r.id)), ["계정이 없어요", "비밀번호를 몰라요", "화면이 이상해요", "다음에 할게요"], "WY3 까닭의 사람 말");
    eq([handoffWhyText("other", "회사 SSO 로만 들어가요"), handoffWhyText("other", ""), handoffWhyText("forgot", "메일이 안 와요"), handoffWhyText(null), handoffWhyText(undefined, "말")],
      ["직접 적음: «회사 SSO 로만 들어가요»", "직접 적음", "비밀번호를 몰라요 — «메일이 안 와요»", "", ""], "WY3 직접 적음 · 까닭+말 · 까닭 없음");
    eq(handoffDeclineFields({ declined: true, reason: "forgot" }), { declined: true, reason: "forgot", why: "비밀번호를 몰라요" }, "WY4 ★ [못 해요]+까닭 → 까닭과 사람 말");
    eq(handoffDeclineFields({ declined: true, reason: "other", note: " SSO 만 돼요 " }), { declined: true, reason: "other", why: "직접 적음: «SSO 만 돼요»", note: "SSO 만 돼요" }, "WY4 직접 적은 말은 note 로도");
    eq([handoffDeclineFields({ declined: true }), handoffDeclineFields({ declined: true, reason: "nope" })], [{ declined: true }, { declined: true }], "WY4 까닭 없음 · 모르는 까닭 → 종전 모양");
    eq([handoffDeclineFields({ done: true }), handoffDeclineFields({ declined: false, reason: "later" })], [{}, {}], "WY4 거절이 아니면 칸이 없다");
    const wLater = handoffWakeText({ done: false, declined: true, reason: "later" });
    ok(/\[못 해요\]를 눌렀어요/.test(wLater) && /다음에 할게요/.test(wLater) && /건너뛰어 주세요/.test(wLater) && !/다른 방법/.test(wLater), "WY5 ★ 다음에 → 묻지 않고 건너뛰기");
    const wForgot = handoffWakeText({ done: false, declined: true, reason: "forgot" });
    ok(/까닭: 비밀번호를 몰라요/.test(wForgot) && /다른 방법이 있으면 그 길로/.test(wForgot) && /건너뛰어 주세요/.test(wForgot), "WY5 ★ 까닭 → 그 까닭에 맞는 다른 길 먼저, 없을 때만 건너뛰기");
    ok(/까닭: 직접 적음: «회사 SSO 로만 들어가요»/.test(handoffWakeText({ done: false, declined: true, reason: "other", note: "회사 SSO 로만 들어가요" })), "WY5 직접 적은 말이 깨우는 말에 실린다");
    const wNone = handoffWakeText({ done: false, declined: true });
    ok(/먼저 물어보고/.test(wNone) && !/까닭:/.test(wNone), "WY5 ★ 까닭이 없으면 무엇이 막혔는지 먼저 묻게 한다(묻지도 않고 끝내지 않는다)");
    ok(!/[A-Za-z]{3,}/.test([wLater, wForgot, wNone, handoffWakeText({ done: false, declined: true, reason: "no_account" }), handoffWakeText({ done: false, declined: true, reason: "broken" }), HANDOFF_WHY_ASK].join(" ")), "WY5 깨우는 말 · 물음에 영어 낱말이 없다");
    eq(handoffReplay({ message: "m", at: 1000, r: { done: false, declined: true, reason: "later" } }, "m", 2000), { done: false, declined: true, reason: "later" }, "WY6 다시 부른 AI 에게도 까닭이 간다");
    ok((op.match(/\.\.\.handoffDeclineFields\(/g) || []).length === 2 && !/\.\.\.\(r\.declined \? \{ declined: true \} : \{\}\) \}/.test(op.slice(op.lastIndexOf("return {"))), "WY7 ★ 두 돌려주기 자리(다시 부름 · 기다림 끝)가 까닭 칸을 싣는다");
    ok(/r: \{ done: r\.done, \.\.\.\(r\.declined \? \{ declined: true \} : \{\}\), \.\.\.\(r\.reason \? \{ reason: r\.reason \} : \{\}\), \.\.\.\(r\.note \? \{ note: r\.note \} : \{\}\) \}/.test(op), "WY7 적어 두는 답(깨우기 · 다시 부름)에 까닭과 말이 실린다");
    ok(/const reason = done \? null : handoffReasonOf\(why\?\.reason\);/.test(ans) && /emit\(\{ type: 'handoff', key: t\.key, answer: \{ done, \.\.\.told \} \}\);/.test(ans), "WY8 ★ 탭 — 모르는 까닭은 버리고, 탭 사건에 답을 싣는다");
  }
  // ── UH. 전하지 못한 넘김의 답을 가져오기 화면이 받는다(#5999 · 운영 2026-12-15 — 도우미가 닫힌 뒤 누른 [완료] 가 알림만 띄우고 멈췄다) ──
  //  사양: 사람이 누른 답을 그 세션에 넣지 못하면, 받을 곳(가져오기 화면)이 «받았다» 고 할 때는 알리지 않고 그 화면이 이어 간다.
  //   받을 곳이 없거나 · 받지 않거나 · 받다가 오류가 나면 종전대로 알린다(가져오기 밖의 일반 세션 화면은 그대로다).
  //  엣지 표:
  //   UH1 받을 곳이 없다 → 안 받음(종전 알림)             UH2 ★ 받을 곳이 받았다 → 받음 · 세션 id 와 답(done)이 그대로 간다
  //   UH3 받을 곳이 안 받았다(false · 참 아닌 값) → 안 받음   UH4 받을 곳이 던졌다 → 안 받음 · 나머지 받을 곳은 그대로 묻는다
  //   UH5 여럿 — 하나라도 받으면 받음 · 모두에게 묻는다        UH6 끊은 받을 곳은 묻지 않는다(다시 끊어도 탈 없음)
  //   UH7 ★ 배선(호스트) — 못 넣었을 때 받을 곳에 먼저 묻고(세션 id · done), 받았으면 알림을 띄우지 않는다
  //   UH8 ★ 배선(셸) — 가져오기 화면의 다리가 이 받을 곳 · 탭 사건 · 살아 있는 도우미 · 떠 있나를 준다
  {
    const { onUnheardHandoff, takeUnheardHandoff, pickHelper } = await import(join(root, "public/app/lib/helper-sessions.js"));
    //  UH9 ★ 가져오기가 보여 줄 도우미 고르기 — 떠 있는 것 먼저 · 없으면 넘김을 남기고 닫힌 **가장 최근** 것만
    const hr = (id, createdAt, o = {}) => ({ id, createdAt, up: false, down: !o.up, busy: false, handoff: false, prompt: "", ...o });
    const pk = (...rows) => { const p = pickHelper(rows); return p ? [p.sessionId, p.closed, p.handoff, p.busy] : null; };
    eq(pk(), null, "UH9 도우미 없음");
    eq(pk(hr("a", 1, { up: true }), hr("b", 2, { up: true, busy: true }), hr("c", 3, { up: true, handoff: true })), ["c", false, true, false], "UH9 떠 있는 것 — 넘김 → 일함 → 맨 앞");
    eq(pk(hr("old", 1, { up: true }), hr("new", 2, { handoff: true })), ["old", false, false, false], "UH9 떠 있는 것이 있으면 닫힌 것을 보지 않는다");
    eq(pk(hr("old", 1), hr("new", 2, { handoff: true, busy: true })), ["new", true, true, false], "UH9 ★ 넘김을 남기고 닫힌 최근 도우미 — 닫혔으니 일하는 중이 아니다");
    eq(pk(hr("new", 2, { down: false, handoff: true })), null, "UH9 ★ 닫혔는지 모르는 도우미(그 컴퓨터가 잠깐 끊겼다)를 쉬는 중으로 세우지 않는다");
    eq(pk(hr("old", 1, { handoff: true }), hr("new", 2, { down: false })), null, "UH9 ★ 최근 것을 모르면 옛것으로 넘어가지 않는다");
    eq(pk(hr("z", 0, { handoff: true })), null, "UH9 만든 때를 모르면 가장 최근인지 가를 수 없다");
    eq(pk(hr("new", 2), hr("old", 1, { handoff: true })), null, "UH9 ★ 더 옛 도우미가 남긴 넘김은 되살리지 않는다(그 뒤 끝낸 연결이다)");
    eq(takeUnheardHandoff("box-1", { done: true }), false, "UH1 받을 곳이 없으면 안 받는다(종전 알림)");
    const seen = [];
    const offA = onUnheardHandoff((sid, r) => { seen.push(["a", sid, r.done]); return sid === "box-1"; });
    eq([takeUnheardHandoff("box-1", { done: true }), seen], [true, [["a", "box-1", true]]], "UH2 ★ 받을 곳이 받으면 받음 — 세션 id 와 답이 그대로 간다");
    eq(takeUnheardHandoff("box-2", { done: false }), false, "UH3 받을 곳이 안 받으면 안 받는다");
    const offT = onUnheardHandoff(() => "yes");
    eq(takeUnheardHandoff("box-2", { done: true }), false, "UH3 참 아닌 값(문자열)은 받은 것이 아니다");
    offT();
    const offB = onUnheardHandoff(() => { throw new Error("받다가 고장"); });
    seen.length = 0;
    eq([takeUnheardHandoff("box-2", { done: true }), seen.length], [false, 1], "UH4 받을 곳이 던지면 안 받음 — 앞의 받을 곳은 그대로 물었다");
    const offC = onUnheardHandoff((sid) => { seen.push(["c", sid]); return true; });
    seen.length = 0;
    eq([takeUnheardHandoff("box-9", { done: true }), seen.map((x) => x[0])], [true, ["a", "c"]], "UH5 하나라도 받으면 받음 · 모두에게 묻는다(던진 곳이 뒤를 막지 않는다)");
    offA(); offB(); offC(); offC();
    seen.length = 0;
    eq([takeUnheardHandoff("box-1", { done: true }), seen.length], [false, 0], "UH6 끊은 받을 곳은 묻지 않는다");
    const fail = op.slice(op.indexOf(".catch((e) => {"), op.indexOf("}, HANDOFF_WAKE_MS);"));
    ok(/if \(takeUnheardHandoff\(S, \{ done: ans\.r\.done, \.\.\.\(ans\.r\.reason \? \{ reason: ans\.r\.reason \} : \{\}\) \}\)\) return;/.test(fail) && fail.indexOf("takeUnheardHandoff(") < fail.indexOf("toast(HANDOFF_WAKE_FAIL)"),
      "UH7 ★ 못 넣었으면 받을 곳에 먼저 묻고, 받았으면 알림을 띄우지 않는다");
    ok((op.match(/toast\(HANDOFF_WAKE_FAIL\)/g) || []).length === 1, "UH7 받지 않았을 때의 알림은 그대로 한 자리다");
    const drive = readFileSync(join(root, "apps/builtin/connect/ui/drive.ts"), "utf8");
    ok(/unheard: \(take\) => onUnheardHandoff\(take\),/.test(drive), "UH8 ★ 가져오기 화면의 다리가 받을 곳을 건다");
    ok(/watch: \(fn\) => onTabEvent\(\(ev\) => \{ if \(ev\.type === 'handoff' \|\| ev\.type === 'tabs'\) fn\(\); \}\),/.test(drive), "UH8 넘김이 뜨거나 걷히면 가져오기 화면에 알린다");
    ok(/helper: \(requested\) => \{\s*\n\s*if \(!data\(\)\.loadedAt\) return null;/.test(drive) && /const rows = \(data\(\)\.hidden \?\? \[\]\)\.map\(/.test(drive) && /return pickHelper\(target \? \[target\] : rows\)/.test(drive) && /up: !!\(s\.live && s\.alive\), down: r\.restorable === true/.test(drive) && /createdAt: s\.createdAt \?\? 0/.test(drive) && /tabsOfSession\(s\.id\)\.some\(\(t\) => !!t\.handoff\)/.test(drive),
      "UH8 ★ 살아 있는 도우미는 숨은 목록의 떠 있는 행 · 넘김은 그 세션의 어느 탭이든 본다 · 목록을 못 읽었으면 모름");
    ok(/alive: \(sid\) => \{\s*\n\s*const s = data\(\)\.loadedAt \? findSess\(sid\) : undefined;\s*\n\s*return s \? !!\(s\.live && s\.alive\) : null;/.test(drive),
      "UH8 ★ 떠 있나 — 행이 멈췄다고 할 때만 거짓 · 목록을 못 읽었거나 행이 없으면 모름(방금 연 세션을 멈춘 것으로 보지 않는다)");
  }
  //  모든 하네스에서 나눈다 — 하네스 이름으로 가르지 않는다.
  const cap = readFileSync(join(root, "src/capabilities/browser.ts"), "utf8");
  ok(/const w = asked > SHORT_WAIT_S \? SHORT_WAIT_S : asked;/.test(cap) && !/SHORT_TOOL_AGENTS/.test(cap), "H13 ★ 넘기기 기다림을 모든 하네스에서 50초씩 나눈다(Codex 만이 아니다)");
}

// panes-kit 의 저장 열쇠 규칙(같은 규칙을 글로 옮긴 것 — panes-kit 은 DOM 을 끌어와 node 에서 못 부른다).
//  ⚠ panes-kit.ts slotStoreKey 가 바뀌면 이 줄도 같이 바꿔야 한다(그때 이 표가 왕복을 다시 잰다).
const tabNum = (slot) => { const m = /#(\d+)$/.exec(slot); return m ? Number(m[1]) : 1; };
const slotStoreKey = (mem, slot) => (tabNum(slot) >= 2 ? mem + "#" + tabNum(slot) : mem);

const S = "box-lively-46e3-1a2b3c4d";
// ── ① 탭 열쇠 ───────────────────────────────────────────────────────────────
eq(sessionOfKey(S), S, "K1 꼬리 없는 열쇠는 세션 그대로");
eq(sessionOfKey(S + "#2"), S, "K2 #숫자 꼬리를 뗀다");
eq(sessionOfKey("a#x"), "a#x", "K3 숫자가 아닌 꼬리는 세션 이름의 일부다");
eq(sessionOfKey("#3"), "#3", "K3 세션 없이 꼬리만이면 떼지 않는다(빈 세션을 만들지 않는다)");
eq(tabNoOfKey(S), "1", "K4 꼬리 없음 → 탭 1");
eq(tabNoOfKey(S + "#7"), "7", "K4 #7 → 탭 7");
eq([1, 0, "", null, "abc", undefined].map((n) => keyOfTab(S, n)), [S, S, S, S, S, S], "K5 1·0·빈값·숫자 아님 → 세션 그대로(최소 1)");
eq([keyOfTab(S, 2), keyOfTab(S, "3"), keyOfTab(S, 3.7)], [S + "#2", S + "#3", S + "#3"], "K6 2 · '3' · 3.7(내림)");
eq([slotOfKey(S), slotOfKey(S + "#4")], ["web", "web#4"], "K7 첫 탭 'web' · 넷째 'web#4'");
for (const k of [S, S + "#2", S + "#9"]) eq(slotStoreKey(S, slotOfKey(k)), k, `K8 왕복 — 웹 칸 저장 열쇠로 되돌리면 같은 탭(${k.slice(-3)})`);
eq(keyOfTab(S, tabNoOfKey(S + "#5")), S + "#5", "K8 번호 왕복 — keyOf(세션, tabNo(열쇠)) = 열쇠");

// ── ①-b 다른 창 표시 사건 — 탭 매핑과 마운트 순서 차이 재생 ───────────────────────
const reveal = (session, tab) => ({ type: "browser", kind: "reveal", session, tab: String(tab) });
eq([browserRevealSlot(reveal(S, 1), S), browserRevealSlot(reveal(S, 4), S)], ["web", "web#4"], "R1 탭 1·4 → 웹 칸 web·web#4");
eq([browserRevealSlot(reveal(S, 2), "box-other-12345678"), browserRevealSlot(reveal(S, 0), S)], [null, null], "R2 다른 세션·비정상 탭은 열지 않는다");
{
  const hub = new BrowserRevealHub();
  const got = [];
  hub.push(reveal(S, 2), 1_000);
  const off = hub.subscribe((ev) => got.push(ev.tab), 1_000 + BROWSER_REVEAL_REPLAY_MS);
  eq(got, ["2"], "R3 재생 유효시간 경계 안은 마운트 때 한 번 재생한다");
  hub.push(reveal(S, 3), 7_000);
  eq(got, ["2", "3"], "R4 구독 뒤 사건은 즉시 받는다");
  off();
  hub.push(reveal(S, 4), 8_000);
  eq(got, ["2", "3"], "R5 해지 뒤 사건은 받지 않는다");
}
{
  const hub = new BrowserRevealHub();
  const got = [];
  hub.push(reveal(S, 2), 1_000);
  hub.subscribe((ev) => got.push(ev.tab), 1_001 + BROWSER_REVEAL_REPLAY_MS);
  eq(got, [], "R6 재생 유효시간 경계 밖은 마운트 때 재생하지 않는다");
}

// ── ② JS 실행 원문 ───────────────────────────────────────────────────────────
//  원문은 async IIFE 식이다 — 간접 eval 로 평가해 페이지에서 executeJavaScript 가 받는 것과 같은 값을 본다.
const run = async (code, expr) => (0, eval)(evalSource(code, expr));
eq(await run("1+2", true), { ok: true, value: 3 }, "V1 식 1+2 → 3");
eq(await run("const a = 2; return a * 3", false), { ok: true, value: 6 }, "V2 본문 → return 값");
eq(await run('throw new Error("x")', false), { ok: false, error: "Error: x" }, "V3 던지면 ok:false + '이름: 메시지'");
eq(await run("undefined", true), { ok: true, value: { __undefined: true } }, "V4 undefined 는 표지로(JSON 에서 사라지지 않게)");
eq(await run("(function hello(){})", true), { ok: true, value: "[function hello]" }, "V5 함수는 이름만");
{
  const r = await run("({a:{b:{c:{d:{e:{f:{g:{h:1}}}}}}}})", true);
  eq(r.value.a.b.c.d.e.f.g, "[깊이 초과]", "V6 깊이 6 을 넘으면 거기서 끊는다(순환·거대 객체 방어)");
}
eq((await run("'x'.repeat(50000)", true)).value.length, 50000, "V7 경계: 50,000자는 그대로");
{
  const v = (await run("'x'.repeat(50001)", true)).value;
  ok(v.length === 50001 && v.endsWith("…") && v.slice(0, 50000) === "x".repeat(50000), "V7 경계: 50,001자는 50,000자 + '…'");
}
eq(await run("await Promise.resolve(5)", true), { ok: true, value: 5 }, "V8 await 를 쓸 수 있다");
eq(await run("10n", true), { ok: true, value: "10n" }, "V9 bigint 는 'Nn' 글로");
{
  let syntax = false;
  try { await run("const a = 1; a", true); } catch (e) { syntax = e instanceof SyntaxError; }
  ok(syntax, "V10 식 모드에 문장을 넣으면 원문 자체가 문법 오류다(부르는 쪽이 본문 모드로 다시 부를 근거)");
  eq(await run("const a = 1; return a", false), { ok: true, value: 1 }, "V10 같은 코드를 본문 모드로는 실행된다");
}
eq((await run("Array.from({length: 201}, (_, i) => i)", true)).value.length, 200, "V11 배열은 200개까지");
{
  //  V12 — 순환은 끊고(지나온 길의 객체를 또 만나면 '[순환]'), 순환이 아닌 공유 참조는 그대로 펼친다.
  const r = (await run("(() => { const a = { x: 1 }; a.self = a; a.list = [a]; return a; })()", true)).value;
  eq([r.x, r.self, r.list[0]], [1, "[순환]", "[순환]"], "V12 자기 참조 객체 — '[순환]' 으로 끊는다");
  const sh = (await run("(() => { const s = { n: 1 }; return { a: s, b: s }; })()", true)).value;
  eq([sh.a.n, sh.b.n], [1, 1], "V12b 순환이 아닌 공유 참조는 둘 다 펼친다");
}
{
  //  V13 — 평범하지 않은 객체(브라우저의 window · document — node 에선 globalThis)는 펼치지 않고 종류 이름만. 곧바로 끝난다.
  const t0 = Date.now();
  const r = await run("globalThis", true);
  eq(r, { ok: true, value: Object.prototype.toString.call(globalThis) }, "V13 전역 객체는 종류 이름만");
  ok(Date.now() - t0 < 1000, "V13 전역 객체 직렬화가 1초 안에 끝난다");
}
{
  //  V14 — 칸 수 예산: 100키 × 200칸(2만 칸)은 5,000칸에서 '[생략…]' 으로 끊긴다.
  const v = (await run("Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['k' + i, Array.from({ length: 200 }, (_, j) => j)]))", true)).value;
  const flat = JSON.stringify(v);
  ok(flat.includes("[생략"), "V14 칸 수 예산을 넘으면 '[생략]' 표지가 남는다");
  ok((flat.match(/\d+/g) || []).length <= 5_100, "V14 펼친 칸이 예산(5,000) 근처에서 멈춘다");
}
{
  //  V15 — Map 은 [키, 값] 쌍으로, 날짜는 ISO 글로.
  eq((await run("new Map([['a', 1]])", true)).value, { __map: [["a", 1]] }, "V15 Map → [키, 값] 쌍");
  eq((await run("new Date(0)", true)).value, "1970-01-01T00:00:00.000Z", "V15 Date → ISO");
}
{
  const src = callSource((a, b, c) => ({ a, b, c }), "a", { b: 1 }, undefined);
  eq((0, eval)(src), { a: "a", b: { b: 1 }, c: null }, "C1 callSource — 인자는 JSON 으로만(undefined → null)");
  ok(!/\bimport\b|\brequire\(/.test(src), "C1 원문에 바깥 이름(import·require)이 끼지 않는다");
}

// ── ③ 호스트 판정 ────────────────────────────────────────────────────────────
//  가짜 webview — 사건 표적(듣기 수를 센다) + 적재 중 여부.
const fakeView = () => {
  const on = new Map();
  let loading = false;
  return {
    addEventListener(type, fn) { if (!on.has(type)) on.set(type, new Set()); on.get(type).add(fn); },
    removeEventListener(type, fn) { on.get(type)?.delete(fn); },
    isLoading: () => loading,
    setLoading(v) { loading = v; },
    emit(type, e) { for (const fn of [...(on.get(type) || [])]) fn(e); },
    count() { let n = 0; for (const s of on.values()) n += s.size; return n; },
  };
};
/** 약속이 끝났나·오류였나를 들여다보는 꼬리표. */
const track = (p) => { const st = { done: false, err: null }; p.then(() => { st.done = true; }, (e) => { st.done = true; st.err = e; }); return st; };
const flush = () => new Promise((r) => setImmediate(r));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MAIN = { isMainFrame: true, isInPlace: false };

{
  const v = fakeView();
  const st = track(loadAndWait(v, () => {}, 5_000));
  ok(v.count() > 0, "L0 배선 — 기다리는 동안 사건을 듣고 있다");
  v.emit("did-stop-loading");                       // 갓 만든 탭의 빈 페이지(about:blank) 멈춤이 늦게 온다
  await flush();
  ok(!st.done, "L1 늦게 온 앞 적재의 멈춤으로 끝나지 않는다");
  v.emit("did-start-loading"); v.emit("did-stop-loading");
  await flush();
  ok(st.done && !st.err, "L1 이번 이동이 시작된 뒤의 멈춤에서 끝난다");
  eq(v.count(), 0, "L13 끝나면 건 듣기를 모두 걷는다");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => {}, 5_000));
  v.emit("did-start-navigation", MAIN); v.emit("did-stop-loading");
  await flush();
  ok(st.done && !st.err, "L2 적재 상태가 안 꺼진 채 갈아탈 때(본 프레임 이동 시작만) — 멈춤에서 끝난다");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => {}, 150));
  v.emit("did-start-navigation", { isMainFrame: false, isInPlace: false }); v.emit("did-stop-loading");
  await flush();
  ok(!st.done, "L3 하위 프레임의 이동 시작은 시작이 아니다 — 그 멈춤으로 끝나지 않는다");
  await wait(220);
  ok(st.done && !st.err, "L3 한도에서 오류 없이 끝난다");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => {}, 5_000));
  v.emit("did-start-navigation", { isMainFrame: true, isInPlace: true }); v.emit("did-navigate-in-page");
  await flush();
  ok(!st.done, "L4 같은 문서 이동 — 곧바로는 안 끝난다");
  await wait(480);
  ok(st.done && !st.err, "L4 같은 문서 이동만 있으면 약 0.4초 뒤 끝난다(한도 5초 전)");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => {}, 5_000));
  v.emit("did-start-loading");
  v.emit("did-fail-load", { isMainFrame: true, errorCode: -105, errorDescription: "ERR_NAME_NOT_RESOLVED", validatedURL: "https://x.invalid/" });
  v.emit("did-stop-loading");
  await flush();
  ok(st.done && /-105/.test(String(st.err?.message)), "L5 본 프레임 실패는 오류로 끝난다(코드가 메시지에)");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => {}, 5_000));
  v.emit("did-start-loading"); v.emit("did-fail-load", { isMainFrame: true, errorCode: -3 }); v.emit("did-stop-loading");
  await flush();
  ok(st.done && !st.err, "L6 ERR_ABORTED(-3)는 오류가 아니다");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => {}, 5_000));
  v.emit("did-start-navigation", MAIN); v.setLoading(false); v.emit("did-navigate");
  await flush();
  ok(st.done && !st.err, "L7 적재 없이 확정만 오면(저장해 둔 페이지 되살리기) 확정에서 끝난다");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => {}, 5_000));
  v.emit("did-start-navigation", MAIN); v.setLoading(true); v.emit("did-navigate");
  await flush();
  ok(!st.done, "L8 확정 때 아직 적재 중이면 거기서 끝내지 않는다");
  v.setLoading(false); v.emit("did-stop-loading");
  await flush();
  ok(st.done && !st.err, "L8 이어서 온 멈춤에서 끝난다");
}
{
  const v = fakeView();
  const t0 = Date.now();
  const st = track(loadAndWait(v, () => {}, 120));
  await wait(40);
  ok(!st.done, "L9 아무 사건이 없으면 한도 전엔 안 끝난다");
  await wait(140);
  ok(st.done && !st.err && Date.now() - t0 >= 115, "L9 한도에서 오류 없이 끝난다");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => Promise.reject(new Error("ERR_ABORTED (-3) loading 'https://a/'")), 5_000));
  await flush();
  ok(!st.done, "L10 걸기가 ERR_ABORTED 로 거절돼도 오류로 끝내지 않는다");
  v.emit("did-start-loading"); v.emit("did-stop-loading");
  await flush();
  ok(st.done && !st.err, "L10 이어서 온 이동의 멈춤에서 끝난다");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => Promise.reject(new Error("ERR_CONNECTION_REFUSED (-102)")), 5_000));
  await flush();
  ok(st.done && /ERR_CONNECTION_REFUSED/.test(String(st.err?.message)), "L11 걸기가 다른 오류로 거절되면(시작 전) 곧바로 오류");
}
{
  const v = fakeView();
  const st = track(loadAndWait(v, () => {}, 120));
  v.emit("did-start-navigation", undefined); v.emit("did-stop-loading");
  await flush();
  ok(!st.done, "L12 이동 시작 사건에 내용이 없으면 시작으로 치지 않는다");
  await wait(180);
  ok(st.done && !st.err, "L12 한도에서 끝난다");
}

//  가짜 찍기 — 순서대로 'hang'(안 끝남) · 'err'(빠른 오류) · 그 밖(그 값으로 성공) · {after:ms, img}(늦게 성공).
const mkCap = (seq) => {
  let i = 0;
  const c = { n: 0, naps: [], pings: 0 };
  c.fn = () => {
    c.n++;
    const s = seq[Math.min(i++, seq.length - 1)];
    if (s === "hang") return new Promise(() => {});
    if (s === "err") return Promise.reject(new Error("UnknownVizError"));
    if (s && typeof s === "object") return new Promise((r) => setTimeout(() => r(s.img), s.after));
    return Promise.resolve(s);
  };
  c.opts = (hidden) => ({ hidden, firstMs: 60, mainMs: 100, ping: async () => { c.pings++; }, nap: async (ms) => { c.naps.push(ms); } });
  return c;
};
const settle = async (p) => { const t0 = Date.now(); try { return { v: await p, ms: Date.now() - t0 }; } catch (e) { return { e, ms: Date.now() - t0 }; } };
{
  const c = mkCap(["img1"]);
  const r = await settle(captureFrame(c.fn, c.opts(false)));
  ok(r.v === "img1" && c.n === 1, "C1 보이는 창 — 한 번 찍어 그 그림");
}
{
  const c = mkCap(["old", "new"]);
  const r = await settle(captureFrame(c.fn, c.opts(true)));
  ok(r.v === "new" && c.n === 2 && c.pings === 1, "C2 숨은 창 — 첫 장(옛 프레임)은 버리고 빈 왕복 뒤 둘째 장");
}
{
  const c = mkCap(["hang"]);
  const r = await settle(captureFrame(c.fn, c.opts(false)));
  ok(/화면을 찍지 못했습니다/.test(String(r.e?.message)) && /데스크톱 앱 창/.test(String(r.e?.message)), "C3 찍기가 안 끝나면 창 안내로 실패");
  ok(c.n === 1 && r.ms >= 95 && r.ms < 190, `C3 다시 기다리지 않는다 — 한도 한 번(100ms) 남짓에 끝(${r.ms}ms · 찍기 ${c.n}번)`);
}
{
  //  본 찍기 한도를 첫 장보다 훨씬 길게 둔다 — «곧바로 실패»(첫 장 한도) 와 «본 찍기까지 기다림»(첫 장 + 본 찍기)의 간격이
  //   좁으면 바쁜 러너의 타이머 지연(수십 ms)만으로 갈린다. 찍기 횟수(c.n)가 본 판정이고 시간은 큰 간격으로만 본다.
  const c = mkCap(["hang"]);
  const r = await settle(captureFrame(c.fn, { ...c.opts(true), mainMs: 2000 }));
  ok(/화면을 찍지 못했습니다/.test(String(r.e?.message)) && c.n === 1 && r.ms < 1000, `C4 숨은 창에서 첫 장부터 안 끝나면 본 찍기 없이 곧바로 실패(${r.ms}ms)`);
}
{
  const c = mkCap(["err", "img2"]);
  const r = await settle(captureFrame(c.fn, c.opts(false)));
  ok(r.v === "img2" && c.n === 2 && c.naps.length === 1 && c.naps[0] === 250, "C5 빠른 오류(프레임 없음)는 0.25초 쉬고 한 번만 다시");
}
{
  const c = mkCap(["err", "hang"]);
  const r = await settle(captureFrame(c.fn, c.opts(false)));
  ok(/화면을 찍지 못했습니다/.test(String(r.e?.message)) && c.n === 2, "C6 다시 찍기가 안 끝나면 창 안내로 실패");
}
{
  const c = mkCap(["err", "img3"]);
  const r = await settle(captureFrame(c.fn, c.opts(true)));
  ok(r.v === "img3" && c.n === 2, "C7 숨은 창 — 버리는 첫 장이 빠른 오류여도 본 찍기로 그림");
}
{
  const c = mkCap(["err", "err"]);
  const r = await settle(captureFrame(c.fn, c.opts(false)));
  ok(String(r.e?.message) === "UnknownVizError", "C8 빠른 오류가 두 번이면 그 오류를 그대로(창 안내로 바꾸지 않는다)");
}
{
  const c = mkCap([{ after: 70, img: "late" }]);
  const r = await settle(captureFrame(c.fn, c.opts(false)));
  ok(r.v === "late" && c.n === 1, "C9 경계 — 한도(100ms) 직전(70ms)에 끝난 찍기는 그 그림");
}

{
  //  P — 스크롤 보내는 법. 숨은 창은 페이지에서 바로(페이지 부호), 보이는 창은 휠 300px 씩(Electron 휠 부호 = 페이지 부호의 반대).
  const W = (dx, dy) => ({ deltaX: dx, deltaY: dy });
  eq(scrollPlan(true, 1200, "down"), { page: { dx: 0, dy: 1200 } }, "P1 숨은 창 · 아래 1200 → 페이지에서 바로 +1200(휠 없음)");
  eq(scrollPlan(true, 500, "up"), { page: { dx: 0, dy: -500 } }, "P2 숨은 창 · 위 500 → -500");
  eq([scrollPlan(true, 700, "right"), scrollPlan(true, 50, "left")], [{ page: { dx: 700, dy: 0 } }, { page: { dx: -50, dy: 0 } }], "P3 숨은 창 · 오른쪽 +700 · 왼쪽 -50");
  eq(scrollPlan(false, 1200, "down"), { wheel: [W(0, -300), W(0, -300), W(0, -300), W(0, -300)] }, "P4 보이는 창 · 아래 1200 → 휠 -300 네 번");
  eq(scrollPlan(false, 650, "up"), { wheel: [W(0, 300), W(0, 300), W(0, 50)] }, "P5 보이는 창 · 위 650 → 휠 +300 · +300 · +50");
  eq([scrollPlan(false, 300, "right"), scrollPlan(false, 900, "left")], [{ wheel: [W(-300, 0)] }, { wheel: [W(300, 0), W(300, 0), W(300, 0)] }], "P6 보이는 창 · 오른쪽 -300 한 번 · 왼쪽 +300 세 번");
  eq([scrollPlan(false, 300, "down").wheel.length, scrollPlan(false, 301, "down").wheel], [1, [W(0, -300), W(0, -1)]], "P7 경계 — 300 은 한 번 · 301 은 두 번(-300, -1)");
  eq([20000, 20001, Infinity, NaN, 0].map((n) => scrollPlan(true, n, "down").page.dy), [20000, 20000, 20000, 600, 600], "P8 경계 — 상한 20,000 · 무한·숫자 아님·0 은 기본 600");
  eq([scrollPlan(true, 100, ""), scrollPlan(true, 100, "x")], [{ page: { dx: 0, dy: 100 } }, { page: { dx: 0, dy: 100 } }], "P9 방향이 없거나 모르면 아래");
}
{
  //  P' — 칸 배율. 사람 칸에 겹친 탭은 휠 거리가 배율의 역수만큼 커져 들어간다(실앱 0.755 에서 1200→1590) → 휠에 배율을 곱해 보낸다.
  const W = (dx, dy) => ({ deltaX: dx, deltaY: dy });
  const sum = (plan) => plan.wheel.reduce((a, w) => a + w.deltaY + w.deltaX, 0);
  eq(scrollPlan(false, 1200, "down", 0.755), { wheel: [W(0, -227), W(0, -226), W(0, -227), W(0, -226)] }, "P10 배율 0.755 · 아래 1200 → -227 · -226 · -227 · -226");
  eq(sum(scrollPlan(false, 1200, "down", 0.755)), -906, "P10 합 = 1200 × 0.755(누적 경계 반올림이라 어긋나지 않는다)");
  eq(scrollPlan(false, 600, "up", 0.5), { wheel: [W(0, 150), W(0, 150)] }, "P11 배율 0.5 · 위 600 → +150 · +150");
  eq(scrollPlan(true, 1200, "down", 0.5), { page: { dx: 0, dy: 1200 } }, "P12 숨은 창의 페이지 굴리기는 배율과 무관");
  const plain = scrollPlan(false, 1200, "down");
  eq([undefined, NaN, 0, -1].map((z) => scrollPlan(false, 1200, "down", z)), [plain, plain, plain, plain], "P13 배율이 없거나 이상하면 1");
  eq(scrollPlan(false, 4, "down", 0.1), { wheel: [W(0, -1)] }, "P14 경계 — 반올림이 0 이어도 -1 하나는 보낸다(안 굴러가지 않게)");
  eq(scrollPlan(false, 300, "down", 4), { wheel: [W(0, -1200)] }, "P15 경계 — 배율 4 · 300 → -1200 하나");
}
{
  //  D — 지금 탭의 배율. 칸에 겹쳤을 때만 칸 배율(0.1~4), 대기·차가움은 transform 이 없어 1.
  const tab = (mode, z) => ({ mode, scale: () => z });
  eq(dockScale(tab("docked", 0.755)), 0.755, "D1 칸에 붙은 탭은 칸 배율");
  eq([dockScale(tab("warm", 0.5)), dockScale(tab("cold", 0.5))], [1, 1], "D2 대기·차가움은 1");
  eq([10, 0.01, NaN].map((z) => dockScale(tab("docked", z))), [4, 0.1, 1], "D3 경계 — 4 로 · 0.1 로 · 못 읽으면 1");
}

// ── E. 데스크톱 오류 문구 → 원격 화면 상태(hostErrorKind) — 문구는 kit 상수에서만 만든다(웹 판 원격 화면이 이 판정을 쓴다) ──
{
  const E = hostErrorKind;
  eq(E(PAUSED_MSG), "paused", "E1 [AI 멈춤] 문구 → paused");
  eq([E(NO_TAB_MSG), E(missingTabMsg("3")), E(missingTabMsg(12))], ["empty", "empty", "empty"], "E2 탭 없음 · 그 번호의 탭 없음 → empty");
  eq(E(shotStuckMessage(5000)), "stuck", "E3 화면을 찍지 못함 → stuck");
  eq([E("Error: " + PAUSED_MSG), E("앞말 " + missingTabMsg("2") + " 뒷말"), E("x " + shotStuckMessage(3000))], ["paused", "empty", "stuck"], "E4 앞뒤에 무엇이 붙어도 들어 있으면 같은 상태");
  eq([E("브라우저 연결이 방금 끊겼습니다"), E(""), E(undefined), E(null)], ["other", "other", "other", "other"], "E5 그 밖 · 빈 값 → other");
  eq(missingTabMsg("9"), "탭 9 이 없습니다 — browser_tabs 로 이 세션의 탭을 확인하세요.", "E6 그 번호의 탭이 없을 때 데스크톱이 내는 문구(AI 가 읽는 문장 — 고치면 이 행도 고친다)");
}

// ── T2' — 없는 번호의 탭을 만드는 것은 이동(navigate)뿐 (#4993 (A) 격리 리뷰) ─────────────────────
//  웹 판 원격 화면이 칸 번호로 처음 주소를 열 때 그 탭이 있어야 한다 — 그래서 이동은 만든다. 사람에게 넘기기 · 보기 · 누르기는
//  종전대로 «탭 n 이 없습니다» 다(넘기기가 빈 탭을 만들어 사람에게 부탁을 걸면, 오타 난 번호 하나로 빈 탭이 쌓인다).
//  화면 층(webview)을 세워야 하는 모듈이라 값으로 못 돌린다 — 부르는 자리를 구문 나무(TS AST)로 센다(문자열 정규식이 아니라).
{
  const HOST = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  const sf = ts.createSourceFile("browser-host.ts", HOST, ts.ScriptTarget.Latest, true);
  const calls = [];
  const visit = (n, fn) => {
    if (ts.isFunctionDeclaration(n) && n.name) fn = n.name.text;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && (n.expression.text === "withTab" || n.expression.text === "pickTab")) {
      calls.push({ callee: n.expression.text, fn, args: n.arguments.map((a) => a.getText(sf)) });
    }
    ts.forEachChild(n, (c) => visit(c, fn));
  };
  visit(sf, null);
  const numbered = calls.filter((c) => (c.callee === "withTab" && c.args[4] === "true") || (c.callee === "pickTab" && c.args[3] === "true")).map((c) => c.fn);
  const passThrough = calls.filter((c) => c.callee === "pickTab" && c.args.length >= 4 && c.args[3] !== "true").map((c) => `${c.fn}:${c.args[3]}`);
  eq([calls.length > 8, numbered, passThrough], [true, ["opNavigate"], ["withTab:makeNumbered"]], "T2' 없는 번호의 탭은 이동(opNavigate)만 만든다 — 넘기기 · 보기 · 누르기는 안 만든다");
  //  T2'' 번호를 짚어 만든 탭은 AI 의 기본 탭(current)으로 삼지 않는다 — 있는 탭을 번호로 짚을 때와 같다(사람이 웹 판에서 연 탭이
  //   AI 의 «지금 쓰는 탭» 이 되지 않게). pickTab 안 «!t && makeNumbered» 갈래에 current.set 이 없어야 한다.
  const ifs = [];
  const findIf = (n) => { if (ts.isIfStatement(n) && n.expression.getText(sf).replace(/\s+/g, " ") === "!t && makeNumbered") ifs.push(n.thenStatement.getText(sf)); ts.forEachChild(n, findIf); };
  findIf(sf);
  eq([ifs.length, ifs.some((x) => /current\.set/.test(x))], [1, false], "T2'' 번호를 짚어 만든 탭은 AI 기본 탭(current)이 아니다");

  //  T3 — 화면을 실제로 쓰기 시작하는 명령만 표시한다. tabs list·close 와 상태 보고는 사람의 칸을 뺏지 않는다.
  const reveals = [];
  const findReveal = (n, fn) => {
    if (ts.isFunctionDeclaration(n) && n.name) fn = n.name.text;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && (n.expression.text === "reveal" || n.expression.text === "revealOnce")) {
      reveals.push(`${fn}:${n.expression.text}`);
    }
    ts.forEachChild(n, (c) => findReveal(c, fn));
  };
  findReveal(sf, null);
  //  opSaveLogin(#5918 vault_save_ask) — 사람에게 «이 사이트의 로그인을 저장할까요?» 를 묻는다. 넘기기처럼 사람이 어느 탭 · 사이트인지 봐야 한다.
  eq(reveals, ["opSaveLogin:reveal", "withTab:revealOnce", "revealOnce:reveal", "opTabs:reveal", "opTabs:revealOnce", "opHandoff:reveal"],
    "T3 읽기·조작(withTab), 탭 생성·선택, 사람에게 넘기기 · 로그인 저장 부탁만 웹 칸을 표시한다");
  ok(/hostPost\('\/api\/ui\/browser\/host\/reveal'/.test(HOST) && /if \(t\.mode !== 'docked'\) requestReveal\(t\)/.test(HOST),
    "T4 표시는 같은 창의 로컬 사건과 다른 창의 서버 사건을 함께 쓴다");
}

// ── DK. 페이지 대화상자(#5883) — 웹 판정(browser-host-kit). 사양 · 엣지 표: 스크래치패드 spec.md DK 행 ──────────────
{
  //  DK1 — action 은 accept · dismiss 둘뿐(모르는 값으로 «확인» 을 누르지 않는다)
  for (const bad of [undefined, null, "", "ok", "yes", true, 1, "ACCEPT", "Accept", " accept"]) {
    ok("error" in dialogAnswer("confirm", bad, undefined), `DK1 action ${JSON.stringify(bad)} 은 오류`);
  }
  //  DK2 — 종류 × action × text
  eq(dialogAnswer("prompt", "accept", "답", "기본"), { accept: true, text: "답" }, "DK2 prompt 확인 + 글 → 그 글");
  eq(dialogAnswer("prompt", "accept", "", "기본"), { accept: true, text: "" }, "DK2 prompt 확인 + 빈 글 → 빈 글(기본값으로 바꾸지 않는다)");
  eq(dialogAnswer("prompt", "accept", undefined, "기본"), { accept: true, text: "기본" }, "DK2 prompt 확인 글 없음 → 기본값");
  eq(dialogAnswer("prompt", "accept", 7, "기본"), { accept: true, text: "기본" }, "DK2 prompt 글이 문자열이 아니면 기본값");
  eq(dialogAnswer("prompt", "dismiss", "답", "기본"), { accept: false }, "DK2 prompt 취소 → 글 없음(페이지는 null)");
  eq(dialogAnswer("confirm", "accept", "버릴 글"), { accept: true }, "DK2 confirm 확인 → 글 버림");
  eq(dialogAnswer("confirm", "dismiss"), { accept: false }, "DK2 confirm 취소");
  eq(dialogAnswer("alert", "accept"), { accept: true }, "DK2 alert 확인");
  eq(dialogAnswer("alert", "dismiss"), { accept: false }, "DK2 alert 취소(어느 쪽이든 닫힌다)");
  //  DK3 — 글 상한 경계
  eq(dialogAnswer("prompt", "accept", "가".repeat(20_000)).text.length, 20_000, "DK3 20000자는 그대로");
  eq(dialogAnswer("prompt", "accept", "가".repeat(20_001)).text.length, 20_000, "DK3 20001자는 20000 으로");
  //  DK4 — describeDialog
  const base = { kind: "confirm", message: "정말 발급하시겠습니까?", defaultText: "x", origin: "https://www.hometax.go.kr", mainFrame: true };
  eq(describeDialog(base), { type: "confirm", message: "정말 발급하시겠습니까?", origin: "https://www.hometax.go.kr", how: dialogHowTo("confirm") },
    "DK4 confirm — 기본값·프레임 칸 없음");
  eq(describeDialog({ ...base, kind: "prompt" }).default_text, "x", "DK4 prompt 만 default_text");
  eq(describeDialog({ ...base, kind: "weird" }).type, "alert", "DK4 모르는 종류 → alert");
  eq(describeDialog({ ...base, mainFrame: false }).frame, "iframe", "DK4 다른 프레임이 띄움");
  ok(!("frame" in describeDialog({ ...base, mainFrame: undefined })), "DK4 프레임을 모르면 iframe 이라 적지 않는다");
  ok(!("origin" in describeDialog({ ...base, origin: "" })), "DK4 출처가 비면 칸 없음");
  eq(describeDialog({ ...base, message: "a".repeat(4_000) }).message.length, 4_000, "DK4 글 4000자 그대로");
  ok(new Set(["alert", "confirm", "prompt"].map(dialogHowTo)).size === 3 && dialogHowTo("prompt").includes("기본값"), "DK4 종류마다 답하는 법이 다르다(prompt 는 기본값으로)");
  //  DK5 — dialogBlockedMessage
  const m300 = dialogBlockedMessage({ kind: "alert", message: "가".repeat(300) });
  const m301 = dialogBlockedMessage({ kind: "alert", message: "가".repeat(301) });
  ok(m300.includes("«" + "가".repeat(300) + "»"), "DK5 페이지 글 300자는 그대로 싣는다");
  ok(m301.includes("«" + "가".repeat(300) + "…»") && !m301.includes("가".repeat(301)), "DK5 301자는 300자 + … 로 자른다");
  ok(dialogBlockedMessage({ kind: "confirm", message: "m" }, 2).includes("2개 더"), "DK5 뒤에 줄 선 수를 알린다");
  ok(!/개 더/.test(dialogBlockedMessage({ kind: "confirm", message: "m" }, 0)), "DK5 줄 선 것이 없으면 수를 안 적는다");
  ok(dialogBlockedMessage({ kind: "prompt", message: "m" }).includes("browser_dialog"), "DK5 무엇을 하면 되는지(browser_dialog)까지");
  //  DK6 — dialogHeadText
  eq(dialogHeadText({ kind: "alert", message: "", origin: "https://www.hometax.go.kr" }), "hometax.go.kr 의 메시지", "DK6 www 를 뗀 호스트");
  eq(dialogHeadText({ kind: "alert", message: "", origin: "http://localhost:8080" }), "localhost:8080 의 메시지", "DK6 포트는 남긴다");
  eq(dialogHeadText({ kind: "alert", message: "", origin: "" }), "이 페이지의 메시지", "DK6 출처 없음");
  eq(dialogHeadText({ kind: "alert", message: "", origin: "아무말" }), "이 페이지의 메시지", "DK6 깨진 출처");
  eq(dialogHeadText({ kind: "alert", message: "", origin: "https://pay.example.com", mainFrame: false }), "pay.example.com 의 메시지 · 페이지 안 프레임", "DK6 iframe 이면 표시");
  //  DK7 — DialogBlockedError
  const de = new DialogBlockedError({ kind: "alert", message: "m" }, 1);
  ok(de instanceof Error && de.name === "DialogBlockedError" && de.dialog.message === "m" && de.more === 1 && de.message === dialogBlockedMessage({ kind: "alert", message: "m" }, 1),
    "DK7 Error 이고 대화상자 · 줄 선 수를 싣는다");
  ok(dialogOpenedNote("누르자", { kind: "confirm", message: "m" }).startsWith("누르자 페이지가 확인 창(confirm)"), "DK7 도중에 떴을 때의 안내");
  //  DK8 — 사람 칸 대화상자의 키(격리 리뷰: [취소]에 초점을 두고 Enter → «확인» 으로 답하던 결함)
  const K8 = (key, onButton, kind = "confirm", composing = false) => dialogKeyAction(key, { onButton, composing, kind });
  eq(K8("Enter", true), null, "DK8 단추 위 Enter 는 가로채지 않는다(그 단추가 눌린다 — [취소]면 취소)");
  eq(K8("Enter", false), "accept", "DK8 단추가 아닌 자리(카드 · 입력칸)의 Enter 는 확인");
  eq(K8("Escape", true), "dismiss", "DK8 Esc 는 어디서든 취소(confirm)");
  eq(K8("Escape", false, "alert"), "accept", "DK8 alert 의 Esc 는 닫기(= 확인)");
  eq(K8("Enter", false, "confirm", true), null, "DK8 한글 조합 중 Enter 는 조합 몫");
  eq(K8("Escape", false, "confirm", true), null, "DK8 한글 조합 중 Esc 도 조합 몫");
  eq(K8("a", false), null, "DK8 그 밖의 키는 건드리지 않는다");
}

// ── DH. 페이지 대화상자 배선(browser-host) — 페이지를 건드리는 명령은 떠 있으면 곧바로 거절 · 찍기·이동·답하기만 통과 ──────────
{
  const HOST2 = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  const sf2 = ts.createSourceFile("browser-host.ts", HOST2, ts.ScriptTarget.Latest, true);
  //  withTab(…) 호출마다 dialogOk(6번째 인자)를 읽는다 — 어떤 명령이 대화상자 위에서도 도는지.
  const calls = [];
  const walk = (n, fn) => {
    if (ts.isFunctionDeclaration(n) && n.name) fn = n.name.text;
    if (ts.isCaseClause(n) && ts.isStringLiteral(n.expression)) fn = "case:" + n.expression.text;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "withTab") {
      const a = n.arguments;
      calls.push(`${fn}:${a.length >= 6 ? a[5].getText(sf2) : "false"}`);
    }
    ts.forEachChild(n, (c) => walk(c, fn));
  };
  walk(sf2, null);
  eq(calls.sort(), [
    "case:eval:false", "case:fill:false", "case:fill_secret:false", "case:read:false", "case:screenshot:true", "case:text:false", "case:upload:false",   // fill_secret(#5918)도 대화상자 위에선 거절
    "opAct:false", "opDialog:true", "opNavigate:true",
  ], "DH1 대화상자 위에서 도는 명령은 찍기 · 이동(먼저 닫는다) · 답하기뿐이다");
  ok(/if \(!dialogOk\) blockIfDialog\(t\);/.test(HOST2), "DH2 withTab 이 dialogOk 가 아니면 곧바로 거절한다");
  ok(/case 'dialog': return opDialog\(S, a\);/.test(HOST2), "DH3 dialog 명령이 이어져 있다");
  const exec = HOST2.slice(HOST2.indexOf("async function exec("), HOST2.indexOf("async function opTabs("));
  ok(/blockIfDialog\(t\);/.test(exec) && /dialogOpened\(t\)/.test(exec) && /watch\.off\(\)/.test(exec), "DH4 exec 는 떠 있으면 안 보내고, 도중에 뜨면 기다리지 않는다(듣기를 끊는다)");
  const nav = HOST2.slice(HOST2.indexOf("async function opNavigate("), HOST2.indexOf("function navThrough("));
  ok(nav.indexOf("dismissDialogs(t)") > 0 && nav.indexOf("dismissDialogs(t)") < nav.indexOf("navThrough(") && (nav.match(/await navThrough\(t, /g) || []).length === 4 && !/loadAndWait\(/.test(nav),
    "DH5 이동은 떠 있던 대화상자를 먼저 닫고, 주소·뒤로·앞으로·새로고침 넷 다 navThrough(→ kit loadThroughDialogs)로 간다");
  ok(/loadThroughDialogs\(t\.view, kick, ms, \{ opened: \(\) => dialogOpened\(t\), dismissAll: \(\) => dismissDialogs\(t\) \}, closed\)/.test(HOST2),
    "DH5b navThrough 가 그 탭의 «뜨면 풀리는 약속» · «전부 취소로 닫기» 를 넘긴다");
  const act = HOST2.slice(HOST2.indexOf("async function opAct("), HOST2.indexOf("const UPLOAD_MAX"));
  ok(/while \(t\.loading && !t\.dialogs\.length && Date\.now\(\) < end\) await nap\(t, 150\);/.test(act), "DH7 누른 뒤 열리는 새 페이지가 대화상자를 띄우면 열기를 더 기다리지 않는다");
  ok(/if \(!document\.hidden \|\| t\.dialogs\.length\) \{ await sleep\(ms\); return; \}/.test(HOST2), "DH8 대화상자가 떠 있으면 숨은 창에서도 타이머로 쉰다(왕복이 곧바로 실패해 빈 고리로 돌지 않게)");
  ok(/if \(t\.dialogs\.length\) return false;/.test(HOST2.slice(HOST2.indexOf("async function ping("))), "DH6 빈 왕복은 대화상자가 떠 있으면 기다리지 않는다");
}

// ── DN. 이동 중 대화상자(#5883 격리 리뷰 B2) — loadThroughDialogs 를 가짜 webview(사건 순서) · 가짜 탭 대화상자로 직접 돌린다 ─────────
//  떠나는 페이지의 창(확정 전)은 닫고 계속 · 새 페이지의 창(확정 뒤)은 닫지 않고 곧바로 'dialog' · 끝없이 띄우면 정한 횟수까지만.
{
  /** 가짜 탭 대화상자 — open() 으로 띄우면 opened 약속이 풀린다. dismissAll 은 떠 있는 것을 비우고 돌려준다. */
  const fakeDialogs = () => {
    const shown = [];
    let waiter = null;
    let dismissCalls = 0;
    return {
      shown, get dismissCalls() { return dismissCalls; },
      open(msg) { const d = { kind: "alert", message: msg }; shown.push(d); const w = waiter; waiter = null; if (w) w(d); },
      watch: {
        opened() { let off = false; const promise = new Promise((r) => { waiter = (d) => { if (!off) r(d); }; }); return { promise, off: () => { off = true; } }; },
        async dismissAll() { dismissCalls++; return shown.splice(0); },
      },
    };
  };
  //  DN1 — 창 없이 열린다 → done · 닫은 것 없음 · 사건 듣개는 다 뗀다
  {
    const v = fakeView(), D = fakeDialogs(), closed = [];
    const st = track(loadThroughDialogs(v, () => {}, 5_000, D.watch, closed));
    v.emit("did-start-loading"); v.emit("did-navigate", MAIN); v.emit("did-stop-loading");
    await flush(); await flush();
    ok(st.done && !st.err && closed.length === 0 && D.dismissCalls === 0 && v.count() === 0, "DN1 창 없이 열림 → done · 닫은 것 0 · 듣개 0");
  }
  //  DN2 — 떠나는 페이지가 확정 전에 띄운 창 → 취소로 닫고 계속 간다 → 다 열리면 done(닫은 것 1)
  {
    const v = fakeView(), D = fakeDialogs(), closed = [];
    let result = null;
    const p = loadThroughDialogs(v, () => {}, 5_000, D.watch, closed).then((r) => { result = r; });
    await flush();
    D.open("작업을 취소했습니다.");                     // 확정 전 — 떠나는 페이지의 것
    await flush(); await flush();
    ok(D.dismissCalls === 1 && result === null, "DN2 확정 전 창은 닫고 아직 기다린다(이동을 끝내지 않았다)");
    v.setLoading(true);
    v.emit("did-start-loading"); v.emit("did-navigate", MAIN);
    v.setLoading(false); v.emit("did-stop-loading");
    await p;
    eq([result, closed.map((d) => d.message), v.count()], ["done", ["작업을 취소했습니다."], 0], "DN2 다 열리면 done · 닫은 것을 돌려준다 · 듣개 0");
  }
  //  DN3 — 새 문서 확정 뒤에 뜬 창(새 페이지의 «로그인이 필요합니다») → 닫지 않고 곧바로 dialog(열기는 아직 안 끝났다)
  {
    const v = fakeView(), D = fakeDialogs(), closed = [];
    let result = null;
    const p = loadThroughDialogs(v, () => {}, 5_000, D.watch, closed).then((r) => { result = r; });
    v.setLoading(true);                               // 실제 webview 처럼 — 확정(did-navigate) 때 아직 열리는 중이다
    v.emit("did-start-loading"); v.emit("did-navigate", MAIN);
    await flush();
    ok(result === null, "DN3 확정만으로 끝내지 않는다(아직 열리는 중)");
    D.open("로그인이 필요합니다.");
    await p;
    eq([result, D.dismissCalls, closed.length, D.shown.length], ["dialog", 0, 0, 1], "DN3 확정 뒤 창은 닫지 않고 곧바로 dialog 로 · 창은 그대로");
    //  열기는 대화상자에 답한 뒤 마저 끝난다 — 그때 남은 기다림(loadAndWait)도 듣개를 다 뗀다(새는 듣개 없음)
    v.setLoading(false); v.emit("did-stop-loading");
    await flush(); await flush();
    eq(v.count(), 0, "DN3 열기가 끝나면 듣개 0(확정 듣개는 돌려줄 때 이미 뗐다)");
  }
  //  DN4 — 떠나는 페이지가 닫자마자 또 띄운다 → 정한 횟수까지만 닫고, 그 뒤엔 이동의 끝(한도)까지 기다린다(끝없이 돌지 않는다)
  {
    const v = fakeView(), D = fakeDialogs(), closed = [];
    let result = null;
    const p = loadThroughDialogs(v, () => {}, 300, D.watch, closed).then((r) => { result = r; });
    for (let i = 0; i < NAV_DIALOG_ROUNDS + 3; i++) { await flush(); D.open("또 " + i); await flush(); await flush(); }
    await p;   // 한도(300ms) 뒤 loadAndWait 가 끝난다
    eq([result, D.dismissCalls], ["done", NAV_DIALOG_ROUNDS], `DN4 ${NAV_DIALOG_ROUNDS}번까지만 닫고 그 뒤엔 한도까지 — 끝없이 쫓지 않는다`);
  }
  //  DN5 — 이동 자체가 실패(did-fail-load) → 그 오류로 끝난다(대화상자 판정이 실패를 삼키지 않는다) · 듣개 0
  {
    const v = fakeView(), D = fakeDialogs(), closed = [];
    const st = track(loadThroughDialogs(v, () => {}, 5_000, D.watch, closed));
    v.emit("did-start-loading");
    v.emit("did-fail-load", { isMainFrame: true, errorCode: -105, errorDescription: "ERR_NAME_NOT_RESOLVED", validatedURL: "https://nope.test/" });
    v.emit("did-stop-loading");
    await flush(); await flush(); await flush();
    ok(st.done && st.err && v.count() === 0, "DN5 이동 실패는 오류로 · 듣개 0");
  }
}

// ── ED. AI 의 편집 단축키는 페이지 안에서만(#6522 · 상민 2026-12-17 «AI 가 브라우저 조작할 때 라이블리 앱 화면 전체가 드래그됨») ──────
//  ⌘A·⌘Z 를 webview.selectAll()·undo()·redo() 로 보내면 Chromium 이 앱 창에서 지금 초점을 쥔 화면으로 보낸다 — AI 가 누른 뒤엔 초점 지킴이가
//  돌려준 셸이다. 실측(Electron 43.3, 2026-12-17): 셸 화면 전체가 선택되고 페이지 칸은 안 골라져 이어 친 날짜가 «2027-01-162027-12-16» 으로 붙었다.
//  A(E1~E17) 키 조합 판정 — 가르는 키는 종전과 같다(A · Z · C·V·X) · B(P1~P15) 페이지 안 동작(가짜 DOM: 부른 명령 · 고른 칸을 적는다) ·
//  N(N1~N4) AI 에게 줄 안내 · C(W1~W3) 배선. 실제 Chromium 에서의 동작(셸 선택 0자 · 칸 글 바뀜 · 되돌리기)은 Electron 하네스로 쟀다
//  (지식 ai-browser-edit-keys-in-page-6522).
{
  const { editKeyCommand, editResultNote } = await import(join(root, "public/app/v2/browser-host-kit.js"));
  const { pageEditCommand } = await import(join(root, "public/app/lib/browser-page.js"));

  // A. 키 조합 판정
  const A = [
    ["E1", ["meta"], "a", "selectAll"], ["E2", ["control"], "a", "selectAll"], ["E3", ["control", "shift"], "a", "selectAll"],
    ["E4", ["meta"], "z", "undo"], ["E5", ["control"], "z", "undo"], ["E6", ["meta", "shift"], "z", "redo"], ["E7", ["control", "shift"], "z", "redo"],
    ["E8", ["control"], "y", null], ["E9", ["meta"], "y", null], ["E10", ["control", "shift"], "y", null],
    ["E11", ["meta"], "c", "clipboard"], ["E11", ["control"], "v", "clipboard"], ["E11", ["control"], "x", "clipboard"],
    ["E12", ["control", "alt"], "a", null], ["E12", ["meta", "alt"], "z", null],
    ["E13", [], "a", null], ["E14", ["shift"], "a", null], ["E15", ["control"], "A", "selectAll"],
    ["E16", ["control"], "k", null], ["E16", ["control"], "enter", null],
    ["E17", [], "", null], ["E17", ["control"], "", null],
  ];
  for (const [id, mods, key, want] of A) assert.equal(editKeyCommand(mods, key), want, `${id} ${[...mods, key].join("+")} 은 ${want} 여야 한다`);
  ok(true, `ED-A 키 조합 판정 ${A.length}행(E1~E17)`);

  // B. 페이지 안 동작 — 가짜 문서 · 요소. log 에 «무엇을 불렀나» 만 적는다(문서 이름:명령 · select:칸).
  const log = [];
  const doc = (name, o = {}) => ({ activeElement: null, execCommand(cmd) { log.push(`${name}:${cmd}`); if (o.throws) throw new Error("막힘"); return true; } });
  const el = (tagName, o = {}) => ({ tagName, id: o.id || "", type: o.type, isContentEditable: !!o.editable, shadowRoot: o.shadowRoot || null,
    contentDocument: o.contentDocument, select() { log.push(`select:${o.id || tagName}`); } });
  const run = (d, cmd) => {
    const saved = globalThis.document;
    log.length = 0;
    globalThis.document = d;
    try { return { r: pageEditCommand(cmd), log: [...log] }; } finally { if (saved === undefined) delete globalThis.document; else globalThis.document = saved; }
  };
  const B = [];
  const row = (id, d, cmd, want) => { const got = run(d, cmd); eq({ scope: got.r.scope, ok: got.r.ok, log: got.log }, want, `${id}`); B.push(id); };
  { const d = doc("top"); d.activeElement = el("INPUT", { id: "f", type: "text" }); row("P1 글 입력칸 → 그 칸 전부 선택 · 문서 명령 0건", d, "selectAll", { scope: "field", ok: true, log: ["select:f"] }); }
  { const d = doc("top"); d.activeElement = el("TEXTAREA", { id: "t" }); row("P2 textarea → 그 칸 전부 선택", d, "selectAll", { scope: "field", ok: true, log: ["select:t"] }); }
  { const d = doc("top"); d.activeElement = el("INPUT", { id: "c", type: "checkbox" }); row("P3 글이 아닌 입력칸(checkbox) → 문서의 전체 선택", d, "selectAll", { scope: "page", ok: true, log: ["top:selectAll"] }); }
  { const d = doc("top"); d.activeElement = el("DIV", { id: "ed", editable: true }); row("P4 글 편집 영역 → 문서의 전체 선택", d, "selectAll", { scope: "editable", ok: true, log: ["top:selectAll"] }); }
  { const d = doc("top"); d.activeElement = el("BODY"); row("P5 초점 없음(body) → 문서의 전체 선택", d, "selectAll", { scope: "page", ok: true, log: ["top:selectAll"] }); }
  { const d = doc("top"); d.activeElement = null; row("P6 activeElement 없음 → 문서의 전체 선택(예외 없음)", d, "selectAll", { scope: "page", ok: true, log: ["top:selectAll"] }); }
  { const inner = doc("inner"); inner.activeElement = el("INPUT", { id: "g", type: "text" });
    const d = doc("top"); d.activeElement = el("IFRAME", { contentDocument: inner });
    row("P7 같은 출처 액자 안 입력칸 → 그 칸 선택 · 바깥 문서 명령 0건", d, "selectAll", { scope: "field", ok: true, log: ["select:g"] }); }
  { const d = doc("top"); d.activeElement = el("IFRAME", { contentDocument: null });
    row("P8 다른 출처 액자(contentDocument null) → 아무것도 안 함 · ok:false", d, "selectAll", { scope: "frame", ok: false, log: [] }); }
  { const d = doc("top"); const fr = el("IFRAME"); Object.defineProperty(fr, "contentDocument", { get() { throw new Error("SecurityError"); } }); d.activeElement = fr;
    row("P9 다른 출처 액자(읽기 예외) → 아무것도 안 함 · ok:false", d, "selectAll", { scope: "frame", ok: false, log: [] }); }
  { const d = doc("top"); d.activeElement = el("MY-FIELD", { shadowRoot: { activeElement: el("INPUT", { id: "s", type: "search" }) } });
    row("P10 열린 shadow root 안 입력칸 → 그 칸 선택", d, "selectAll", { scope: "field", ok: true, log: ["select:s"] }); }
  { const d = doc("top"); d.activeElement = el("INPUT", { id: "f", type: "text" }); row("P11 글 입력칸에서 되돌리기 → 문서의 undo(칸 선택 안 함)", d, "undo", { scope: "field", ok: true, log: ["top:undo"] }); }
  { const d = doc("top"); d.activeElement = el("INPUT", { id: "f", type: "email" }); row("P11 글 입력칸에서 다시 하기 → 문서의 redo", d, "redo", { scope: "field", ok: true, log: ["top:redo"] }); }
  { const d = doc("top", { throws: true }); d.activeElement = el("BODY"); row("P12 문서 명령이 예외 → ok:false(밖으로 안 샌다)", d, "selectAll", { scope: "page", ok: false, log: ["top:selectAll"] }); }
  { const d = doc("top"); d.activeElement = el("INPUT", { id: "n", type: "" }); row("P13 type 이 빈 input → 글 칸(기본 text)", d, "selectAll", { scope: "field", ok: true, log: ["select:n"] }); }
  { const inner = doc("inner"); inner.activeElement = el("DIV", { id: "ed", editable: true });
    const d = doc("top"); d.activeElement = el("IFRAME", { contentDocument: inner });
    row("P14 같은 출처 액자 안 글 편집 영역 → 액자 문서의 undo(바깥 0건)", d, "undo", { scope: "editable", ok: true, log: ["inner:undo"] }); }
  { let leaf = doc("leaf"); leaf.activeElement = el("INPUT", { id: "deep", type: "text" });
    let d = leaf;
    for (let i = 0; i < 20; i++) { const up = doc(`d${i}`); up.activeElement = el("IFRAME", { contentDocument: d }); d = up; }
    row("P15 액자가 너무 깊다(20겹) → 닿지 못한 것으로 · 어느 문서에도 명령 0건", d, "selectAll", { scope: "frame", ok: false, log: [] }); }
  ok(B.length === 16, `ED-B 페이지 안 동작 ${B.length}행(P1~P15)`);
  // N. AI 에게 줄 안내
  const blocked = ["selectAll", "undo", "redo"].map((c) => editResultNote(c, { ok: false, scope: "frame" }));
  ok(new Set(blocked).size === 3 && blocked.every((n) => /iframe/.test(n)), "N1 액자에 막힘 → 명령마다 다른 안내 · 액자 때문임을 말한다");
  const noop = ["undo", "redo"].map((c) => editResultNote(c, { ok: false, scope: "field" }));
  ok(noop.every((n) => n && !/iframe/.test(n)) && new Set(noop).size === 2, "N2 페이지에서 아무 일도 안 함(되돌릴 것 없음) → 안내(액자 안내와 다르다)");
  eq(["selectAll", "undo", "redo"].map((c) => editResultNote(c, { ok: true, scope: "field" })), ["", "", ""], "N3 잘 됐으면 안내 없음");
  eq([editResultNote("undo", null), editResultNote("undo", undefined), editResultNote("undo", {})], ["", "", ""], "N4 결과가 없거나 비었으면 안내 없음(부재 입력)");

  // C. 배선 — browser-host 의 key 동작
  //  주석(왜 안 쓰는지 적은 글)은 빼고 코드만 본다 — 줄 주석은 줄 머리 · 빈칸 뒤의 // 만(문자열 속 https:// 는 남긴다)
  const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  eq(stripComments("const u = 'https://x.test/a'; v.go(); // v.selectAll() 는 안 쓴다\n/* v.undo() */ w();"), "const u = 'https://x.test/a'; v.go(); \n w();",
    "W1 주석 빼기 — 주석만 빠지고 문자열 속 https:// 뒤 코드는 남는다");
  const codeOf = (f) => stripComments(readFileSync(join(root, f), "utf8"));
  const hostSrc = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  ok(/editKeyCommand\(mods, k\)/.test(codeOf("web/v2/browser-host.ts")), "W1 주석을 뺀 코드에 key 동작이 남아 있다(빼기가 코드를 지우지 않았다)");
  //  webview 를 쥐는 파일 셋 — 탭 대장 · 명령 실행 · 웹 판 원격 화면
  for (const f of ["web/v2/browser-host.ts", "web/v2/browser-tabs.ts", "web/v2/remote-web.ts"]) {
    assert.doesNotMatch(codeOf(f), /\.(?:selectAll|undo|redo)\(\s*\)/, `★ W1 ${f} 가 webview 의 selectAll()·undo()·redo() 를 부른다 — 앱 창에서 초점을 쥔 화면(셸)으로 가 라이블리 앱 화면 전체가 선택된다`);
  }
  const keyBlock = /\} else if \(act === 'key'\) \{[\s\S]*?\} else if \(act === 'scroll'\) \{/.exec(hostSrc)?.[0] ?? "";
  ok(keyBlock.length > 0, "W 배선 — key 동작 덩어리를 찾았다");
  assert.match(keyBlock, /const edit = editKeyCommand\(mods, k\);/, "★ W2 key 동작이 편집 단축키를 editKeyCommand 로 가르지 않는다");
  assert.match(keyBlock, /if \(edit === 'clipboard'\) \{ skipped\.push\(combo\); continue; \}/, "W3 클립보드 단축키를 건너뛰지 않는다");
  assert.match(keyBlock, /exec\(t, callSource\(pageEditCommand, edit\)/, "★ W2 편집 단축키를 페이지 안(pageEditCommand)에서 하지 않는다");
  assert.match(keyBlock, /const note = editResultNote\(edit, r\);\s*if \(note\) notes\.push\(note\);/, "W3 편집 명령의 결과(액자에 막힘 · 아무 일도 안 함)를 알리지 않는다");
  assert.match(keyBlock, /if \(notes\.length\) out\.note = /, "W3 모은 안내를 결과에 싣지 않는다");
  ok(true, "ED-C 배선 W1~W3");
}

// ── RD. 읽기는 크기가 0 인 껍데기 안도 본다(#6921 · 2026-12-28 클릭업 «Enter your password to create an API token») ──────
//  클릭업은 창을 <cu-modal>(display:inline · 0x0) 안에 position:fixed 로 그린다. 껍데기에서 멈추면 창 안의 비밀번호 칸 · 단추가
//  목록에 없어, AI 가 ref 를 못 받고 볼트 값도 넣을 수 없었다.
//  RD1 ★ 0x0 inline 껍데기(두 겹) 안의 칸 · 단추가 나온다 · 껍데기 자신은 안 나온다
//  RD2 display:none · visibility:hidden 안은 그대로 안 본다 · RD3 넘침을 자르는(overflow:hidden) 0x0 상자 안도 안 본다
//  RD4 display:contents 안은 전과 같이 본다 · RD5 checkVisibility 가 없는 구형에서도 같다 · RD6 query 로도 찾는다
{
  const { pageRead } = await import(join(root, "public/app/lib/browser-page.js"));
  const run = (tree, opts = {}, legacy = false) => {
    const mk = (n, parent) => {
      const el = { tagName: n.tag.toUpperCase(), id: n.id || "", type: n.type, value: n.value || "", parentElement: parent, shadowRoot: null, isContentEditable: false, isConnected: true,
        textContent: n.text || "", innerText: n.text || "", _s: { display: "block", visibility: "visible", overflowX: "visible", overflowY: "visible", cursor: "auto", ...n.style },
        getAttribute: (k) => (n.attrs && k in n.attrs ? n.attrs[k] : null), closest: () => null, querySelector: () => null,
        getBoundingClientRect: () => { const [w, h] = n.size || [100, 20]; return { left: 0, top: 0, width: w, height: h, right: w, bottom: h }; } };
      const up = (e, f) => { for (let x = e; x; x = x.parentElement) if (f(x)) return true; return false; };
      if (!legacy) el.checkVisibility = () => el._s.display !== "contents" && !up(el, (x) => x._s.display === "none") && el._s.visibility !== "hidden";
      el.children = (n.kids || []).map((k) => mk(k, el));
      return el;
    };
    const body = mk({ tag: "body", size: [800, 600], kids: tree }, null);
    const keep = {}; const set = { window: { innerWidth: 800, innerHeight: 600 }, document: { body, title: "t", documentElement: { scrollHeight: 600 }, querySelector: () => null }, location: { href: "https://x.test/" }, getComputedStyle: (e) => e._s, scrollX: 0, scrollY: 0 };
    for (const k of Object.keys(set)) { keep[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: set[k], configurable: true, writable: true }); }
    try { return pageRead({ filter: "interactive", max: 100, ...opts }).tree; }
    finally { for (const k of Object.keys(set)) { if (keep[k]) Object.defineProperty(globalThis, k, keep[k]); else delete globalThis[k]; } }
  };
  const pw = { tag: "input", type: "password", attrs: { "aria-label": "Password" } };
  const go = { tag: "button", type: "submit", text: "Confirm Password" };
  const shell = (style, kids, size = [0, 0]) => ({ tag: "cu-modal", size, style, kids });
  const both = /textbox "Password" \[e\d+\][^\n]*\(password\)\n- button "Confirm Password"/;
  for (const legacy of [false, true]) {
    const at = legacy ? " · RD5 구형" : "";
    const open = run([shell({ display: "inline" }, [shell({ display: "inline" }, [{ tag: "div", size: [448, 215], kids: [pw, go] }])])], {}, legacy);
    assert.match(open, both, `RD1${at} ★ 0x0 껍데기 안의 비밀번호 칸과 단추가 나온다`);
    assert.equal(open.split("\n").length, 2, `RD1${at} 껍데기 자신은 싣지 않는다`);
    assert.equal(run([shell({ display: "none" }, [pw, go])], {}, legacy), "", `RD2${at} display:none 안은 안 본다`);
    assert.equal(run([shell({ display: "block", visibility: "hidden" }, [pw, go])], {}, legacy), "", `RD2${at} visibility:hidden 안은 안 본다`);
    assert.equal(run([shell({ display: "block", overflowX: "hidden", overflowY: "hidden" }, [pw, go])], {}, legacy), "", `RD3${at} 넘침을 자르는 0x0 상자 안은 안 본다`);
    assert.match(run([shell({ display: "contents" }, [pw, go])], {}, legacy), both, `RD4${at} display:contents 안은 본다`);
  }
  assert.match(run([shell({ display: "inline" }, [pw, go])], { query: "confirm" }), /^- button "Confirm Password" \[e\d+\]$/, "RD6 query 로도 찾는다");
  ok(true, "RD 읽기 — 크기 0 껍데기 안의 칸 · 단추(RD1~RD6)");
}

console.log(`\n${pass} 통과`);
