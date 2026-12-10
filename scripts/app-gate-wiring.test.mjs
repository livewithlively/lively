#!/usr/bin/env node
// #5965 셀프서브 온보딩 — **배선**. 판정(app-gate-rules) · 연결 화면(connect-hub) · «이 컴퓨터» 칸(me-computer)은 각자의 시험이 재고,
//  여기는 그것들이 «제자리에 꽂혔는가» 만 잰다 — 화면 · DB 없이 소스에서(scripts/vault-switch.test.mjs 와 같은 방식).
//  ★ #6055(2026-12-10 원준 «홈 위에 뒤 비치는 모달은 싹 없애 · 전체 화면 연결 화면으로 통일») — 브라우저의 홈 위 모달을 걷었다.
//   브라우저와 앱이 같다: 처음 오는 사람은 곧장 처음 설정(#/welcome)으로 가고, 앱 문 대상이면 그 화면이 연결 화면이다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  N1  ★ 부팅이 홈 위 모달을 띄우지 않는다 — 문 계획 · 모달 · 잠금 · 풀린 뒤 갈 곳 판정이 남아 있지 않다
//  N2  ★ 처음 오는 사람의 자동 진입(#/welcome)은 브라우저 · 앱을 가리지 않는다(문 상태로 막는 가지가 없다)
//  N3  문 상태는 자동 진입 전에 미리 묻는다(처음 오는 사람만) — 처음 설정 화면이 같은 답을 쓴다
//  N4  자동 안내 카드 팝업은 문과 상관없이 부팅 끝에 한 번 시도한다
//  N5  app-gate.ts 는 상태 읽기만 — 화면(모달)을 그리지 않는다
//  W6  앱 소개를 넘기는 콜백(onAppIntroDone)이 남아 있지 않다
//  W8  처음 설정(#/welcome) — 문 상태를 읽어, 앱 문 대상이면 가져오기 페이지(처음 설정 띠가 서는 모드)를 셸 안에 그대로 세운다(#6065 — 사이드바를 걷지 않는다).
//      대상이 아니면 종전 처음 설정이 선다(같은 가지의 뒤쪽)
//  W8b ★ (#6065) 처음 설정도 셸을 민낯으로 만들지 않는다 — 평소 가져오기와 같은 화면이다(왼쪽 메뉴는 가져오기에 켜진다)
//  W9  [가져오기](#/connect · #/connect/<칸>) — 가져오기 화면 하나가 그린다. 칸만 바꾸는 이동은 화면을 새로 짜지 않고, 다른 화면으로 가면 걷는다.
//      웹에서 넘어온 칸(?take=)은 한 번만 쓴다 — 주소에서 걷고 화면을 새로 세워 곧바로 시작한다
//  W9b 연결을 세션에 맡기는 길(drive)은 두 모드 모두 셸이 준다 — AI 가 조작할 브라우저가 없는 화면에는 주지 않고, 그 안의 세션 화면은 스스로 주소를 바꾸지 않는다
//  H3  화면이 연결 화면의 스타일을 싣는다
//  W7  앱 메뉴 «이 컴퓨터 설정…» → 설정 창의 그 칸(tab:'computer')
//  M1  설정 목록 — «내 컴퓨터» 는 늘(고급 설정 앞) · «사용량» 은 매니지드에서만(계정 · 보안 뒤) (#5965 2026-12-09)
//  M2  두 칸은 처음 펼 때 묻는다(창을 열 때 묻지 않는다)
//  M3  창이 이미 떠 있는데 다른 칸을 지목받으면 그 칸으로 옮긴다 · 닫으면 그 손잡이를 놓는다 · 목록에 없는 칸을 지목받으면 프로필
//  H1  ★ 화면이 옛 문 모달의 스타일을 싣지 않는다 · 그 시트가 없다
//  (코어 창구 me_app_gate 와 계정 서버 읽기의 배선은 src/capabilities/delivery/app-gate-view.test.ts 의 K11 · K11b 가 잰다 — 여기서 다시 재지 않는다.)
import { existsSync, readFileSync } from "node:fs";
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
ok(!/planAppGate|startAppGate|unlockDest|gateMode|gateBoot|gateHadBoot|apg-locked/.test(MAIN), "N1 ★ 부팅이 홈 위 모달을 띄우지 않는다(문 계획 · 모달 · 잠금 · 풀린 뒤 갈 곳이 없다)",
  (MAIN.match(/planAppGate|startAppGate|unlockDest|gateMode|gateBoot|gateHadBoot|apg-locked/g) || []).join(","));
ok(/\n\s*if \(!boot && !wsSwitched && state\.me && state\.me\.first_run === true && !onboardingDone\(\)\) \{\s*\n\s*boot = '#\/welcome';\s*\n\s*markWelcomeSeen\(\);/.test(MAIN),
  "N2 ★ 처음 오는 사람은 브라우저든 앱이든 곧장 처음 설정으로 간다(else 가지가 아니다)");
{ const iPre = MAIN.indexOf("if (!wsSwitched && state.me?.first_run === true && !onboardingDone()) void appGateOnce();"), iAuto = MAIN.indexOf("boot = '#/welcome'");
  ok(iPre > 0 && iAuto > iPre, "N3 문 상태를 자동 진입 전에 미리 묻는다(처음 오는 사람만)", `pre@${iPre} auto@${iAuto}`); }
ok(/\} else \{\s*\n\s*void maybeShowShareGuide\(\);/.test(MAIN), "N4 자동 안내 카드 팝업은 문과 상관없이 시도한다");
{ const GATE_TS = code(read("web/v2/app-gate.ts"));
  ok(GATE_TS.length > 200 && /export async function appGateOnce\(\)/.test(GATE_TS), "N5 app-gate.ts 를 읽었다 · 상태 읽기(appGateOnce)가 있다", GATE_TS.length);
  ok(!/\bel\(|createElement|inert|apg-|confirmDialog/.test(GATE_TS), "N5 ★ app-gate.ts 는 화면을 그리지 않는다", (GATE_TS.match(/\bel\(|createElement|inert|apg-|confirmDialog/g) || []).join(",")); }
ok(!/onAppIntroDone/.test(MAIN), "W6 앱 소개를 넘기는 콜백이 남아 있지 않다");
{
  const wel = (MAIN.match(/\} else if \(page === 'welcome'\) \{[\s\S]*?\n    \} else if \(page === /) || [""])[0];
  ok(wel.length > 200, "W8 처음 설정 가지를 읽었다(빈 글에 대고 통과하지 않는다)", wel.length);
  const iGate = wel.indexOf("const gate = await appGateOnce();"), iHub = wel.indexOf("renderConnectHub(hubHost, { mode: 'onboarding'"), iOld = wel.indexOf("renderOnboarding(host, {");
  ok(iGate > 0 && iHub > iGate && iOld > iHub, "W8 ★ 처음 설정은 문 상태를 먼저 읽고, 대상이면 연결 화면(처음 설정 모드) · 아니면 종전 처음 설정", `gate@${iGate} hub@${iHub} old@${iOld}`);
  ok(/const gate = await appGateOnce\(\);\s*\n\s*if \(seq !== tab\.seq\) return;\s*\n\s*if \(gate\.state != null\) \{/.test(wel), "W8 ★ 기다리는 사이에 다른 화면으로 갔으면 그리지 않는다 · 대상 판정은 문 상태가 있나(null 이 아닌가)");
  ok(!/ob-bare/.test(wel.slice(0, iOld)) && /markActive\('connect'\);/.test(wel.slice(iGate, iOld)) && /\(tab as any\)\.ob = \{ destroy: \(\) => \{ obHub\.destroy\(\); \} \};\s*\n\s*return;/.test(wel),
    "W8 ★ 셸 안에 그대로 선다(사이드바를 걷지 않는다) · 떠날 때 걷는다 · 종전 처음 설정을 함께 세우지 않는다");
  ok(/renderConnectHub\(hubHost, \{ mode: 'onboarding', drive: hubDrive\(\), onDone: /.test(wel),
    "W8b ★ 처음 설정 주소도 같은 가져오기 화면을 부른다");
  const con = (MAIN.match(/\} else if \(page === 'connect'\) \{[\s\S]*?\n    \} else if \(page === /) || [""])[0];
  ok(/if \(hub && hub\.alive\(\) && !take\) hub\.select\(seg1 \|\| null\);\s*\n\s*else \{ hub\?\.destroy\(\); \(tab as any\)\.hub = renderConnectHub\(tab\.center, \{ mode: 'normal', pane: seg1 \|\| null, drive: hubDrive\(\), take: take \? take\.split\(','\) : null,/.test(con)
    && /const take = params\.get\('take'\);/.test(con) && /location\.replace\(location\.pathname \+ location\.search \+ to\)/.test(con),
    "W9 ★ [연결] 은 연결 화면(평상시 모드)이 그린다 — 칸만 바꾸는 이동은 화면을 새로 짜지 않는다");
  ok(!/renderConnect\(|renderConnectApp\(|renderConnectData\(/.test(MAIN), "W9 셸이 옛 목록 · 상세를 직접 그리지 않는다(연결 화면이 부른다)");
  //  W9b — 연결을 세션에 맡기는 길(세션 화면 · AI 가 조작하는 브라우저)은 셸이 준다. 그 브라우저가 없는 화면(브라우저로 연 웹 · 한 화면 모드)에는 주지 않는다.
  ok(/function hubDrive\(\): HubDrive \| null \{\s*\n\s*if \(SOLO \|\| EMBEDDED \|\| !hasBrowserSurface\(\)\) return null;/.test(MAIN), "W9b ★ AI 가 조작할 브라우저가 없는 화면에는 세션에 맡기는 길을 주지 않는다(그 화면의 [연결] 은 직접 연결 상세를 연다)");
  ok(/onResumed: \(nid\) => moved\(nid\)/.test(MAIN), "W9b ★ 연결 화면 안의 세션 화면은 되살아나도 스스로 주소를 바꾸지 않는다(처음 설정이 끊기지 않게 — 새 id 를 연결 화면에 알린다)");
  ok(/if \(\(tab as any\)\.hub && [^\n]*!== 'connect'\) \{ \(\(tab as any\)\.hub as Hub\)\.destroy\(\); \(tab as any\)\.hub = null; \}/.test(MAIN), "W9 다른 화면으로 가면 연결 화면을 걷는다");
}
ok(/onOpenComputerSettings\(\(\) => openMeModal\(\{ tab: 'computer' \}\)\);/.test(MAIN), "W7 ★ 앱 메뉴 «이 컴퓨터 설정…» → 설정 창의 그 칸");

// ── 설정 창 ──
const secFn = (ME.match(/function secList\(\): Sec\[\] \{[\s\S]*?\n\}/) || [""])[0];
ok(/if \(s\.key === 'advanced'\) out\.push\(COMPUTER_SEC\);/.test(secFn) && !/computerBridge/.test(secFn), "M1 ★ «내 컴퓨터» 는 늘 서고(웹에서도 — 목록 · 이름 · 연결 끊기) 고급 설정 바로 앞에 낀다");
ok(/if \(s\.key === 'account' && managed\(\)\) out\.push\(USAGE_SEC\);/.test(secFn), "M1 ★ «사용량» 은 매니지드에서만 · 계정 · 보안 바로 뒤");
ok(/const managed = \(\): boolean => !!\(state\.me[^\n]*\?\.workspace\?\.hub_url;/.test(ME), "M1 매니지드 판정은 hub_url");
ok(!/key: '(computer|usage)'/.test((ME.match(/const SECS: Sec\[\] = \[[\s\S]*?\n\];/) || [""])[0]) && /const SECS: Sec\[\] = \[/.test(ME), "M1 기본 목록(SECS)에는 둘 다 없다 — secList 가 끼운다");
ok(/const secs = secList\(\);/.test(ME) && !/\bSECS\.forEach\(/.test(ME), "M1 창은 그 목록(secList)으로 그린다");
ok(/\{ const pc = computerPane\(pane\); panes\.set\('computer', pc\.node\); lazy\.set\('computer', pc\.init\); \}/.test(ME),
  "M2 ★ «내 컴퓨터» 는 처음 펼 때 묻는다(lazy)");
ok(/if \(secs\.includes\(USAGE_SEC\)\) \{ const us = usagePane\(pane\); panes\.set\('usage', us\.node\); lazy\.set\('usage', us\.init\); \}/.test(ME),
  "M2 ★ «사용량» 도 처음 펼 때 묻는다 — 목록에 있을 때만 만든다");
ok(/if \(openBack\) \{ if \(opts\.tab && showOpen\) showOpen\(opts\.tab\); return; \}/.test(ME), "M3 ★ 창이 떠 있는데 다른 칸을 지목받으면 그 칸으로 옮긴다(두 장을 띄우지 않는다)");
ok(/showOpen = \(k\) => \{ if \(panes\.has\(k\)\) show\(k\); \};/.test(ME), "M3 없는 칸으로는 옮기지 않는다");
ok(/openBack = null; showOpen = null;/.test(ME), "M3 닫으면 그 손잡이를 놓는다(닫힌 창을 움직이지 않는다)");
ok(/secs\.some\(\(x\) => x\.key === opts\.tab\) \? opts\.tab : 'profile'|secs\.find\(\(x\) => x\.key === opts\.tab\)[^\n]*'profile'/.test(ME), "M3 목록에 없는 칸을 지목받으면 프로필에서 연다");

// ── 화면 ──
ok(!/56-app-gate\.css/.test(HTML) && !existsSync(join(root, "public/styles/56-app-gate.css")), "H1 ★ 옛 문 모달의 스타일을 싣지 않는다 · 그 시트가 없다");
ok(/<link rel="stylesheet" href="\.\/styles\/57-connect-hub\.css">/.test(HTML), "H3 화면이 연결 화면의 스타일을 싣는다");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
