// 얇은 판 응답의 «앞이 잘렸나» · «처음» 제목 읽기(web/lib/trail-head.ts, #6308) + 화면 배선.
//
//  재현하는 사고(실측 2026-12-15 #6254): 서버가 77.7MB 옛 대화를 빼고 이어 붙였는데 X-Log-From 은 0 이었다. 화면은 from>0 일 때만
//   «앞이 잘렸다» 고 보아, 콘솔 «처음 시킨 것» 에 남은 기록의 첫 말 «안녕» 을 보였다. 이제 서버가 X-Log-Head-Cut · X-Log-Head-Title 을 준다.
//  사양: 스크래치 spec.md 의 F 표 — F12(헤더가 정본 · 없으면 종전) · F13(제목 디코드 · 깨진 값 · 안 잘렸으면 무시) · F14 · F15(배선).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (p) => readFileSync(path.join(root, p), "utf8");
const out = mkdtempSync(path.join(tmpdir(), "trail-head-"));
execFileSync(path.join(root, "node_modules/typescript/bin/tsc"),
  [path.join(root, "web/lib/trail-head.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck"], { stdio: "inherit" });
const { trailHeadOf } = await import(path.join(out, "trail-head.js"));

let pass = 0, fail = 0;
const check = (cond, n, why = "기대와 다르다") => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — ${why}`); } };
const J = (v) => JSON.stringify(v);
const eq = (got, want, n) => check(J(got) === J(want), n, `기대 ${J(want)} · 실제 ${J(got)}`);
/** 응답 헤더 흉내 — 이름은 대소문자를 가리지 않는다(fetch Headers 와 같다). */
const hdr = (o) => { const m = new Map(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v])); return (n) => (m.has(n.toLowerCase()) ? m.get(n.toLowerCase()) : null); };
const TITLE = "첫 번째 대화의 작업 내역을 정리해 주세요.";

// ── F12 헤더가 정본 · 없으면 종전(from>0) ──
eq(trailHeadOf(hdr({ "X-Log-From": "0", "X-Log-Head-Cut": "1" })).headCut, true, "F12a ★from 이 0 이어도 서버가 잘렸다고 하면 잘림(옛 대화가 빠진 판)");
eq(trailHeadOf(hdr({ "X-Log-From": "4096", "X-Log-Head-Cut": "0" })).headCut, false, "F12b from>0 이어도 서버가 안 잘렸다고 하면 안 잘림(가운데만 잘린 판)");
eq(trailHeadOf(hdr({ "X-Log-From": "4096" })).headCut, true, "F12c 헤더 없음(옛 서버) → from>0 이면 잘림(종전)");
eq(trailHeadOf(hdr({ "X-Log-From": "0" })).headCut, false, "F12d 헤더 없음 · from 0 → 안 잘림(종전)");
eq(trailHeadOf(hdr({})).headCut, false, "F12e 아무 헤더도 없음 → 안 잘림");
eq(trailHeadOf(hdr({ "X-Log-From": "0", "X-Log-Head-Cut": "yes" })).headCut, false, "F12f 모르는 값 → 종전 판정(from 0 → 안 잘림)");

// ── F13 제목 ──
eq(trailHeadOf(hdr({ "X-Log-Head-Cut": "1" })).headTitle, null, "F13e 새 서버가 첫 지시를 모르면 null을 보존한다");
eq(trailHeadOf(hdr({ "X-Log-From": "4096" })).headTitle, undefined, "F13f 구 서버는 제목을 판단할 수 없어서 기존 폴백을 유지한다");
eq(trailHeadOf(hdr({ "X-Log-Head-Cut": "1", "X-Log-Head-Title": encodeURIComponent(TITLE) })), { headCut: true, headTitle: TITLE }, "F13a 한글 제목을 되돌려 읽는다");
eq(trailHeadOf(hdr({ "X-Log-Head-Cut": "1", "X-Log-Head-Title": "%E0%A4%A" })).headTitle, null, "F13b 깨진 인코딩 → 제목 없음(던지지 않는다)");
eq(trailHeadOf(hdr({ "X-Log-Head-Cut": "0", "X-Log-Head-Title": encodeURIComponent(TITLE) })).headTitle, null, "F13c 안 잘렸으면 제목은 쓰지 않는다");
eq(trailHeadOf(hdr({ "X-Log-Head-Cut": "1", "X-Log-Head-Title": encodeURIComponent("   ") })).headTitle, null, "F13d 빈 제목 → 없음");

// ── F15 배선(화면) — 발자취 읽기가 이 판정을 쓰고 · 셸이 콘솔에 넘기고 · 콘솔이 서버 제목을 먼저 쓴다(F14) ──
const trail = read("web/session-trail.ts");
check(/import \{ trailHeadOf \} from '\.\/lib\/trail-head\.js'/.test(trail) && /\.\.\.trailHeadOf\(\(h\) => res\.headers\.get\(h\)\)/.test(trail), "F15a 발자취 읽기가 응답 헤더로 판정한다");
const panes = read("web/v2/panes.ts");
check(/trailCut = !!\(r\.ok && r\.headCut\);/.test(panes) && /trailHeadTitle = r\.ok && r\.headCut \? r\.headTitle : undefined;/.test(panes), "F15b 셸은 서버 판정(headCut)과 제목을 받는다 — from>0 이 아니다");
check(/trailHeadTitle: \(\) => \(trailW && trailCut \? trailHeadTitle : undefined\)/.test(panes), "F15c 셸이 콘솔에 «처음» 제목을 넘긴다(잘렸을 때만)");
check(/trailCut = false;\s*trailHeadTitle = undefined;/.test(panes), "F15d 새 발자취를 읽기 전에 지난 판정을 지운다");
const con = read("web/v2/panes-console.ts");
check(/firstAskText\(asks, \{ headCut: !!ctx\.trailHeadCut\?\.\(\), headTitle: ctx\.trailHeadTitle\?\.\(\), logTitle: s\?\.logTitle, chained: !!s\?\.continuedFrom \}\)/.test(con),
  "F14 콘솔 «처음 시킨 것» — 서버 제목이 줄 제목보다 먼저");

// ── F15 배선(서버) — 두 라우트가 두 헤더를 싣는다 ──
const logRoutes = read("src/sessions/session-log-routes.ts");
check(/res\.setHeader\("X-Log-Head-Cut", headCut \? "1" : "0"\)/.test(logRoutes) && /const enc = headCut && headTitle \? headTitleHeader\(headTitle\) : null;/.test(logRoutes)
  && /const st = await stitchBoxChain\(known, win\.from, \{ taken, viewable, readThin, hasLog \}\);/.test(logRoutes)
  && /const hasLog = async \(conv: string\): Promise<boolean> => \(await sessionLogWatermark\(nodeId, conv\)\) > 0;/.test(logRoutes), "F15e 노드 얇은 판 — 이어 붙이기가 판정하고(기록 없는 대화는 «처음» 이 아니다) 두 헤더를 싣는다");
const chatRoutes = read("src/terminal/chat-routes.ts");
// 중앙: 본문에서 빠진 첫 기록과 읽기 실패도 잘림으로 센다. 제목은 다른 박스가 가져간 경우 돌려주지 않는다.
check(chatRoutes.includes("const headCut = !!report.omittedHead || report.dropped > 0 || from > 0 || headReadFailed;")
  && chatRoutes.includes('res.setHeader("X-Log-Head-Cut", headCut ? "1" : "0")')
  && chatRoutes.includes("headCut && !taken.has(headConv)")
  && chatRoutes.includes("await ownedSessionTitle(headConv, requester)"), "F15f 중앙 얇은 판 — 빠진 첫 기록을 감지하고 제목 조회를 제한한다");

console.log(`\n${fail ? "✗" : "✓"} trail-head: ${pass} 통과 · ${fail} 실패`);
if (fail) process.exit(1);
