// #2172 — 새 UI 새 세션의 **기본 실행 노드**. 지시(윤상민 2026-08-27): "디폴트가 직전에 선택했던 노드인데,
//  항상 중앙 컴퓨터가 가장 낮은 우선순위, 내 활성화된 노드가 높은 우선순위로. 활성화된 노드가 여러개면
//  그중 가장 최근에 활성화된 노드를 선택해줘."
//
//  규칙(web/v2/run-prefs.ts defaultNodeId): 켜져 있는 **내 컴퓨터** > 켜져 있는 **공유 컴퓨터** > **중앙**('').
//  꺼진 노드는 후보가 아니다(서버가 409 로 막는다).
//
//  ⚠ #3833(2026-09-09) — 동률 깨기가 바뀌었다. 종전엔 «가장 최근에 붙은 것»(connectedAt) 하나였는데, 그것은
//   사람이 어디서 일하는지를 재지 못한다: 게이트웨이가 재시작하면 전 노드가 **동시에** 재접속하므로(실측:
//   두 노드의 connectedAt 이 134ms 차) 사실상 핸드셰이크 경주가 기본 컴퓨터를 정했다. 그래서 세션 23개가
//   도는 맥북을 두고 세션 0개인 PC 가 기본이 됐다(윤상민 신고). 이제 **내 컴퓨터끼리는 세션이 도는 쪽**이
//   이기고 connectedAt 은 마지막 동률 깨기로 남는다. 아래 S 절이 그 표다.
//
//  ⚠ 값(규칙)과 소스텍스트를 함께 보는 이유: 규칙이 맞아도 화면이 그걸 안 부르고 기억(prefs.node)을 되살리면
//   그대로고, 서버가 mine·connectedAt 을 안 실어 보내면 규칙이 늘 '목록 첫 노드'로 무너진다(조용한 회귀).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };
const eq = (got, want, name) => { assert.equal(got, want, `${name} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); pass++; console.log(`ok  ${name}`); };

// 번들은 브라우저 코드다 — core.js 가 최상단에서 location 등을 읽으므로 최소 스텁을 깔고 부른다(#2022 log-rows 와 같은 방식).
globalThis.window = globalThis;
globalThis.location = { href: "http://localhost/", hash: "", search: "", pathname: "/", origin: "http://localhost" };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.document = { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }), addEventListener() {}, documentElement: {}, body: {} };
const { defaultNodeId, nodeCanRunAi } = await import(pathToFileURL(join(root, "public/app/v2/run-picker.js")).href);
// #3778 — 규칙의 집은 run-prefs.ts 로 옮겨졌다(run-picker 는 재수출). [⚙] 기본값 창의 «실행 컴퓨터» 설정을 실제 노드로
//  푸는 resolveNodeDefault 도 거기 산다 — 설정이 비었으면(규칙대로) 이 규칙과 **같은 답**이어야 한다.
const { resolveNodeDefault, resolveNodeChoice, NODE_CENTRAL, nodeOptions, nodeWhere, saveRunPrefs, saveSessionDefaults, runPrefs, needsLoginAt, nodeAiLogin } = await import(pathToFileURL(join(root, "public/app/v2/run-prefs.js")).href);

const n = (id, o) => ({ id, name: id, ...o });

// ── A. 후보가 없을 때는 중앙('') ────────────────────────────────────────────
eq(defaultNodeId([]), "", "A1 노드가 하나도 없으면 중앙");
eq(defaultNodeId([n("mac", { mine: true, online: false, connectedAt: null })]), "", "A2 내 노드가 꺼져 있으면 중앙(꺼진 노드엔 세션을 못 만든다)");
eq(defaultNodeId([n("box", { mine: false, shared: true, online: false })]), "", "A3 공유 노드가 꺼져 있어도 중앙");

// ── B. 켜져 있는 내 컴퓨터가 최우선 ──────────────────────────────────────────
eq(defaultNodeId([n("mac", { mine: true, online: true, connectedAt: 100 })]), "mac", "B1 켜져 있는 내 노드 하나면 그것");
eq(defaultNodeId([
  n("old", { mine: true, online: true, connectedAt: 100 }),
  n("new", { mine: true, online: true, connectedAt: 900 }),
]), "new", "B2 켜진 내 노드가 여럿이면 가장 최근에 붙은 것");
eq(defaultNodeId([
  n("new", { mine: true, online: true, connectedAt: 900 }),
  n("old", { mine: true, online: true, connectedAt: 100 }),
]), "new", "B3 목록 순서와 무관하게 최신 연결이 이긴다");
eq(defaultNodeId([
  n("off", { mine: true, online: false, connectedAt: null }),
  n("on", { mine: true, online: true, connectedAt: 10 }),
]), "on", "B4 꺼진 내 노드는 건너뛰고 켜진 내 노드");

// ── C. 등급이 연결시각을 이긴다 — 내 것 > 공유 > 중앙 ────────────────────────
eq(defaultNodeId([
  n("shared", { mine: false, shared: true, online: true, connectedAt: 900 }),
  n("mine", { mine: true, online: true, connectedAt: 100 }),
]), "mine", "C1 공유 노드가 더 최근에 붙었어도 내 노드가 이긴다");
eq(defaultNodeId([
  n("shared-a", { mine: false, shared: true, online: true, connectedAt: 100 }),
  n("shared-b", { mine: false, shared: true, online: true, connectedAt: 900 }),
]), "shared-b", "C2 내 노드가 없으면 공유 노드 중 최근 것(중앙은 가장 낮다)");
eq(defaultNodeId([n("mine-shared", { mine: true, shared: true, online: true, connectedAt: 1 })]), "mine-shared",
  "C3 내 노드를 관리자가 공유로 지정해도 '내 것' 등급(shared 와 mine 은 직교)");

// ── D. 구 게이트웨이 폴백 — mine·connectedAt 을 안 줄 때 ─────────────────────
eq(defaultNodeId([
  n("theirs", { shared: true, online: true }),
  n("mine", { online: true }),
]), "mine", "D1 mine 미보고면 '공유가 아니면 내 것'으로 본다");
eq(defaultNodeId([
  n("first", { mine: true, online: true }),
  n("second", { mine: true, online: true }),
]), "first", "D2 connectedAt 미보고로 동률이면 서버가 준 목록 순서를 따른다(안정 정렬)");

// ── G. #2172 회귀(윤상민 2026-08-28 신고, 매니지드) — **AI 를 못 띄우는 노드를 자동 기본으로 뽑았다** ──
//  그 PC 는 하네스 탐지에서 `shell` 만 보고한다. 노드를 고르면 그 PC 가 띄울 수 있는 것만 남기는 규칙(#1744)과
//  겹치면서 제공자 목록이 통째로 비고, 제공자·모델·추론강도 세 칸이 잠긴 채 **기억해 둔 하네스로만** 세션이
//  열렸다(클로드를 고를 방법이 없었다). 종전엔 기본이 '직전에 고른 값'이라 직접 고를 때만 들어가던 자리를,
//  #2172 가 '가장 최근에 붙은 내 노드'로 바꾸면서 **자동으로** 들어가게 만들었다.
//  → 자동 기본은 AI 를 하나라도 띄울 수 있는 노드만 고른다. 직접 고르는 것은 그대로 된다.
//  사양·엣지 표는 스크래치패드 spec2.md — 아래 번호가 그 행이다.
eq(defaultNodeId([n('win', { mine: true, online: true, connectedAt: 900, harnesses: ['shell'] })]), "",
  "G7 켜진 노드가 shell 뿐이면 중앙 — AI 를 못 고르는 자리에 자동으로 보내지 않는다");
eq(defaultNodeId([
  n('win', { mine: true, online: true, connectedAt: 900, harnesses: ['shell'] }),
  n('mac', { mine: true, online: true, connectedAt: 100, harnesses: ['claude', 'shell'] }),
]), 'mac', "G8 더 최근에 붙었어도 AI 가 없으면 진다");
eq(defaultNodeId([
  n('win', { mine: true, online: true, connectedAt: 900, harnesses: ['shell'] }),
  n('team', { mine: false, shared: true, online: true, connectedAt: 100, harnesses: ['codex'] }),
]), 'team', "G9 '내 것' 등급보다 '열 수 있나'가 먼저다");
eq(defaultNodeId([
  n('a', { mine: true, online: true, connectedAt: 100, harnesses: ['claude'] }),
  n('b', { mine: true, online: true, connectedAt: 900, harnesses: ['claude'] }),
]), 'b', "G10 둘 다 AI 가 있으면 기존 규칙 그대로(최근 우선)");
eq(defaultNodeId([
  n('off', { mine: true, online: false, connectedAt: null, harnesses: ['claude'] }),
  n('win', { mine: true, online: true, connectedAt: 900, harnesses: ['shell'] }),
]), "", "G11 꺼진 AI 노드와 켜진 shell-only 뿐이면 중앙");

// nodeCanRunAi 자체의 경계 — 미보고는 '제한 없음'이라야 목록(nodeAllow)과 기본값이 갈리지 않는다.
eq(nodeCanRunAi(n('x', { harnesses: ['shell'] })), false, "G1 shell 뿐이면 AI 를 못 연다");
eq(nodeCanRunAi(n('x', { harnesses: ['claude', 'shell'] })), true, "G2 AI 가 하나라도 있으면 된다");
eq(nodeCanRunAi(n('x', { harnesses: ['codex'] })), true, "G3 셸이 없어도 AI 만 있으면 된다");
eq(nodeCanRunAi(n('x', {})), true, "G4 미보고(구 번들)는 제한 없음으로 본다");
eq(nodeCanRunAi(n('x', { harnesses: [] })), true, "G5 빈 배열도 미보고와 같게 본다");
eq(nodeCanRunAi(n('x', { harnesses: ['shell', 'shell'] })), false, "G6 셸만 여러 개여도 AI 는 없다");

// ── D. [⚙] 기본값 창의 «실행 컴퓨터» 설정 → 실제 노드(#3778 안 C) — 규칙을 덮되, 비었거나 못 쓰면 규칙으로 ──
{
  const mineOn = n('m1', { mine: true, online: true, connectedAt: 10 });
  const sharedOn = n('s1', { shared: true, online: true, connectedAt: 20 });
  const mineOff = n('m0', { mine: true, online: false });
  const nodes = [sharedOn, mineOn, mineOff];
  eq(resolveNodeDefault(nodes, ''), defaultNodeId(nodes), "D1 설정이 비었으면(규칙대로) 규칙과 같은 답");
  eq(resolveNodeDefault(nodes, NODE_CENTRAL), '', "D2 «항상 중앙» 은 노드가 켜져 있어도 중앙");
  eq(resolveNodeDefault(nodes, 's1'), 's1', "D3 특정 노드를 골랐고 켜져 있으면 그 노드");
  eq(resolveNodeDefault(nodes, 'm0'), defaultNodeId(nodes), "D4 고른 노드가 꺼져 있으면 규칙으로");
  eq(resolveNodeDefault(nodes, 'ghost'), defaultNodeId(nodes), "D5 사라진 노드를 가리키면 규칙으로");
  eq(resolveNodeDefault([], 'm1'), '', "D6 노드가 하나도 없으면 중앙");
}

// ── S. 동률 깨기(#3833) — 내 컴퓨터끼리는 «세션이 도는 쪽» ────────────────────
//  사양: ①소유가 세션 수를 이긴다 ②내 것끼리는 세션 수 ③그래도 같으면 최근 접속
//   ④공유끼리는 세션 수를 안 본다(거기 도는 건 남의 세션이라 «내가 쓰는 곳»을 뜻하지 않는다) ⑤미보고는 0.
eq(defaultNodeId([
  n('win', { mine: true, online: true, connectedAt: 1788947605917, sessions: 0 }),
  n('mac', { mine: true, online: true, connectedAt: 1788947605783, sessions: 23 }),
]), 'mac', "S1 내 것끼리는 세션 수가 최근접속을 이긴다(신고 그 상황 — 134ms 차)");
eq(defaultNodeId([
  n('old', { mine: true, online: true, connectedAt: 100, sessions: 0 }),
  n('new', { mine: true, online: true, connectedAt: 900, sessions: 0 }),
]), 'new', "S2 세션이 둘 다 0 이면 최근접속이 깬다");
eq(defaultNodeId([
  n('busy', { mine: false, shared: true, online: true, connectedAt: 100, sessions: 99 }),
  n('recent', { mine: false, shared: true, online: true, connectedAt: 900, sessions: 0 }),
]), 'recent', "S3 공유끼리는 세션 수를 안 본다 — 남의 세션이다");
eq(defaultNodeId([
  n('team', { mine: false, shared: true, online: true, connectedAt: 900, sessions: 99 }),
  n('mine', { mine: true, online: true, connectedAt: 100, sessions: 0 }),
]), 'mine', "S4 소유가 세션 수를 이긴다");
eq(defaultNodeId([
  n('a', { mine: true, online: true, connectedAt: 100 }),
  n('b', { mine: true, online: true, connectedAt: 900 }),
]), 'b', "S5 세션 수 미보고(구 게이트웨이)는 0 으로 보고 최근접속으로 깬다");
eq(defaultNodeId([
  n('shellbusy', { mine: true, online: true, connectedAt: 900, sessions: 99, harnesses: ['shell'] }),
  n('ai', { mine: true, online: true, connectedAt: 100, sessions: 0, harnesses: ['claude'] }),
]), 'ai', "S6 세션이 아무리 많아도 AI 를 못 띄우면 진다(자격이 순위보다 먼저)");

// ── R. 폴백을 조용히 하지 않는다(#3833) — 어디서 어디로 왜 옮겼는지가 값으로 나온다 ──
//  이게 없으면 «내가 고른 컴퓨터가 아닌 데서 열린 이유» 를 화면이 말할 수 없다(종전 상태).
{
  const macN = n('mac', { mine: true, online: true, connectedAt: 10, sessions: 23 });
  const winOff = n('win', { mine: true, online: false, sessions: 0 });
  const winShell = n('win', { mine: true, online: true, connectedAt: 90, harnesses: ['shell'] });
  const both = [macN, n('win', { mine: true, online: true, connectedAt: 90, sessions: 0 })];
  const deep = (got, want, name) => { assert.deepEqual(got, want, name); pass++; console.log(`ok  ${name}`); };
  deep(resolveNodeChoice(both, NODE_CENTRAL), { id: '', fellBack: null }, "R1 «항상 중앙» 은 폴백이 아니다");
  deep(resolveNodeChoice(both, 'win'), { id: 'win', fellBack: null }, "R2 고른 컴퓨터가 켜져 있으면 그대로 — 폴백 아님");
  deep(resolveNodeChoice(both, ''), { id: 'mac', fellBack: null }, "R3 아무것도 안 골랐으면 규칙대로 — 폴백이 아니다");
  deep(resolveNodeChoice([macN, winOff], 'win'),
    { id: 'mac', fellBack: { id: 'win', name: 'win', why: 'offline' } }, "R4 꺼진 컴퓨터 → 사유 offline");
  deep(resolveNodeChoice(both, 'ghost'),
    { id: 'mac', fellBack: { id: 'ghost', name: 'ghost', why: 'gone' } }, "R5 목록에 없는 컴퓨터 → 사유 gone");
  deep(resolveNodeChoice([macN, winShell], 'win'),
    { id: 'mac', fellBack: { id: 'win', name: 'win', why: 'no-ai' } }, "R6 AI 를 못 띄우는 컴퓨터 → 사유 no-ai");
  deep(resolveNodeChoice([winOff], 'win'),
    { id: '', fellBack: { id: 'win', name: 'win', why: 'offline' } }, "R7 갈 곳이 중앙뿐이어도 사유는 남는다");
  // 두 자리가 갈리면 «칸이 말하는 곳»과 «실제로 열리는 곳»이 어긋난다.
  for (const pref of ['', NODE_CENTRAL, 'win', 'ghost']) {
    eq(resolveNodeDefault(both, pref), resolveNodeChoice(both, pref).id, `R8 id 만 내는 쪽이 같은 답 (pref='${pref}')`);
  }
}

// ── E. 화면이 그 규칙을 실제로 쓰나 — 기억(prefs.node)을 기본으로 되살리지 않는다 ──
//  #3778 뒤 구조: 규칙(defaultNodeId·isAiHarness·nodeCanRunAi)은 run-prefs.ts, 화면(run-picker.ts)은 그걸 부른다.
const PICKER = read("web/v2/run-picker.ts");
const PREFS = read("web/v2/run-prefs.ts");
const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const codeOnly = strip(PICKER);
const prefsOnly = strip(PREFS);
//  (#6237) 규칙이 쓸 AI(want — 그 AI 가 로그인된 곳을 먼저)를 함께 넘긴다. 설정 → 규칙으로 매번 다시 정하는 것은 그대로다.
ok(/const nodeKey = \(\): string => resolveNodeDefault\(nodes, nodePref\(\)(?:, want\(\))?\)/.test(codeOnly)
  && /const nodePref = \(\): string => \(remember \? sessionDefaults\(\)\.nodeDefault : nodePrefLocal\)/.test(codeOnly),
  "E1 노드 값은 매번 «실행 컴퓨터 설정(nodeDefault) → 규칙» 으로 다시 정한다(캐시된 직전 값을 되살리지 않는다)");
ok(/id: defaultNodeId\(nodes(?:, want)?\)/.test(prefsOnly) && /if \(pref === NODE_CENTRAL\) return \{ id: '', fellBack: null \};/.test(prefsOnly),
  "E2 설정이 비었거나 못 쓰면 규칙(defaultNodeId)으로 떨어진다");
ok(!/prefs\.node\b/.test(codeOnly) && !/\bp\.node\b/.test(prefsOnly) && !/prefs\.node\b/.test(prefsOnly),
  "E3 실행 노드는 기억(prefs.node)을 기본으로 읽지 않는다 — 이 지시의 핵심(nodeDefault 는 사람이 창에서 고른 설정이지 직전 값이 아니다)");
ok(/node:\s*nodeKey\(\)/.test(codeOnly), "E4 생성 바디의 node 는 그 값이다");

// ── W. 배선 — 빈 목록 문구가 둘로 갈리나, 셸 판정이 한 곳인가 ────────────────
//  값(규칙)이 맞아도 화면이 여전히 '지난번 설정 그대로'만 말하면, 왜 못 고르는지는 화면에서 답을 못 얻는다.
ok(/harnesses\.length \? 'AI 프로그램을 찾지 못했습니다' : '지난번 설정 그대로'/.test(codeOnly),
  "W1 고를 것이 없을 때 — 카탈로그를 받았으면 'AI 를 못 찾았어요', 못 받았으면 '지난번 설정 그대로'");
//  #2172 실측 — 그 PC 에 AI 가 깔려 있어도 PATH 를 못 물려받으면 탐지가 빈손이 된다. 화면이 '없다'고
//  단정하면 사람이 설치를 다시 하러 간다. 단정하는 문구가 다시 들어오면 여기서 잡는다.
ok(!/AI 가 없어요/.test(codeOnly), "W1b 없다고 단정하는 문구를 쓰지 않는다");
ok(/provSel\.title = harnesses\.length/.test(codeOnly), "W1c 왜 못 찾았는지 확인할 거리를 title 로 남긴다");
ok(/export const isAiHarness = \(key: string\): boolean => key !== 'shell'/.test(prefsOnly) && !/const isAiHarness\b/.test(codeOnly),
  "W2a 셸 제외 판정이 이름 붙은 한 곳(run-prefs)에 있다 — 화면에 사본이 없다");
ok(/filter\(\(h\) => isAiHarness\(h\.key\)/.test(codeOnly) && /harnesses\.some\(isAiHarness\)/.test(prefsOnly),
  "W2b 목록 거르기(paint)와 노드 판정(nodeCanRunAi)이 같은 규칙을 쓴다");

// ── F. 서버가 규칙의 근거를 실어 보내나 ─────────────────────────────────────
const ROUTES = read("src/terminal/routes.ts");
const REGISTRY = read("src/node/registry.ts");
ok(/mine:\s*n\.owner_member === me/.test(ROUTES), "F1 /terminal/config 가 mine(내 소유)을 준다");
ok(/connectedAt:\s*live\.get\(n\.id\)\?\.connectedAt/.test(ROUTES), "F2 /terminal/config 가 connectedAt(연결 시각)을 준다");
ok(/connectedAt:\s*Date\.now\(\)/.test(REGISTRY), "F3 노드 연결이 수립될 때 그 시각을 기록한다");
ok(/connectedAt:\s*c\.connectedAt/.test(REGISTRY), "F4 liveNodes() 가 그 시각을 노출한다");
ok(/sessions:\s*live\.get\(n\.id\)\?\.sessions/.test(ROUTES), "F5 /terminal/config 가 sessions(지금 도는 세션 수)를 준다");
//  #3833 — 노드 축만 다시 읽는 가벼운 경로. 이게 없으면 화면은 전체 config 를 다시 받거나(비싸다) 굳은 값을 쓴다.
ok(/req\.query\.only/.test(ROUTES) && /runNodesFor/.test(ROUTES), "F6 서버에 노드 축만 다시 주는 경로가 있다");

// ── N. 신선도(#3833) — online 은 «지금» 이라 캐시가 굳으면 화면이 거짓말한다 ──────
//  이 절이 없으면, 노드 목록을 세션 내내 한 번만 받는 종전 구조로 되돌아가도 아무도 못 잡는다.
//  실제로 그렇게 굳어서 «켜져 있는 맥북이 홈에서 계속 꺼짐으로 보이고 [시키기]가 딴 PC 로 갔다».
ok(/export async function refreshNodes/.test(codeOnly), "N1 노드 축만 다시 읽는 문이 있다");
ok(/config\?only=nodes/.test(codeOnly), "N2 그 문은 전체 config 가 아니라 노드 축만 부른다");
ok(/const freshenNodes = \(maxAgeMs = 5000\): void => \{\s*void refreshNodes\(/.test(codeOnly)
  && /nodeSel\.addEventListener\('pointerenter', \(\) => freshenNodes\(\)\)/.test(codeOnly) && /nodeSel\.addEventListener\('focus', \(\) => freshenNodes\(\)\)/.test(codeOnly),
  "N3 줄의 실행 컴퓨터 칸은 손이 닿는 순간 노드 축을 다시 읽는다 — «지금 꺼짐» 은 지금 사실이어야 한다");
//  (#6237) 답이 «보내지 않는다(null)» 일 수 있고, 다시 읽기 전에 중앙 로그인 답도 읽는다 — 다시 읽는다는 사실은 그대로다.
ok(/const resolve = async \(\): Promise<RunPick(?: \| null)?> => \{[\s\S]{0,320}await refreshNodes\(/.test(codeOnly),
  "N4 [시키기] 직전에도 다시 읽는다");
ok(/toast\(/.test(codeOnly) && /fellBack/.test(codeOnly), "N5 폴백이 났으면 화면이 그 사실을 말한다");
for (const [f, why] of [["web/v2/launch-composer.ts", "홈 · 휴대폰 공유 창"], ["web/v2/panes-parts.ts", "프로젝트"]]) {
  ok(/await runPicker\??\.resolve\(\)|runPicker \? await runPicker\.resolve\(\)/.test(strip(read(f))),
    `N6 ${why} 컴포저가 value() 가 아니라 resolve() 로 연다 (${f})`);
}

// ── K. 실행 컴퓨터 칸이 줄로 돌아왔다(#3778, 원준 2026-09-19 «매번 [⚙] 에 들어가기 귀찮다») ──────────────
//  값의 집은 nodeDefault 하나 — 칸이 쓰고, [⚙] 창은 더 이상 그 항목을 들고 있지 않다. 둘이 한 값을 나눠 쓰면
//  «창 저장이 칸에서 고른 값을 덮는다» 가 생긴다(K3 가 그 회귀를 잡는다).
{
  const me = n("mac", { name: "Macbookui-MacBookAir.local", online: true, mine: true, sessions: 3, connectedAt: 10 });
  const win = n("win", { name: "WIN-PC", online: true, mine: true, sessions: 0, connectedAt: 20 });
  const off = n("old", { name: "old-pc", online: false, mine: true });
  const noai = n("sh", { name: "shell-box", online: true, mine: true, harnesses: ["shell"] });
  const shared = n("team", { name: "team-box", online: true, shared: true, mine: false });
  const label = (ns, v) => (nodeOptions(ns).find((o) => o.v === v) || {}).t;
  const offOf = (ns, v) => (nodeOptions(ns).find((o) => o.v === v) || {}).off;

  // 선택지 표 — «자동» 줄은 지금 풀린 곳의 이름을 함께 적는다(닫힌 칸만 보고 어디서 열리는지 알 수 있어야 한다).
  eq(nodeOptions([]).map((o) => o.v).join(","), ",central", "K1a 노드가 없으면 자동·중앙 두 줄뿐");
  eq(label([], ""), "자동 · 중앙 컴퓨터", "K1b 켜진 컴퓨터가 없으면 자동 = 중앙");
  eq(label([me, win], ""), "자동 · Macbookui-MacBookAir.local", "K1c 자동 줄은 규칙이 고른 컴퓨터(세션이 도는 내 맥)를 이름으로 적는다");
  eq(label([shared], ""), "자동 · team-box", "K1d 내 컴퓨터가 없으면 켜진 공유 컴퓨터를 적는다");
  eq(label([off, noai], ""), "자동 · 중앙 컴퓨터", "K1e 꺼진·AI 없는 컴퓨터는 자동의 후보가 아니다");
  eq(label([me], "central"), "중앙 컴퓨터", "K1f 중앙 줄");
  eq(label([me], "mac"), "Macbookui-MacBookAir.local", "K1g 켜진 노드는 이름만");
  eq(label([shared], "team"), "team-box (공유)", "K1h 공유 노드는 (공유)");
  eq(label([off], "old"), "old-pc (지금 꺼짐)", "K1i 꺼진 노드는 그렇다고 적는다");
  eq(label([noai], "sh"), "shell-box (AI를 못 찾음)", "K1j AI 를 못 띄우는 노드는 «못 찾음»(단정하지 않는다)");
  eq(offOf([me], "mac"), false, "K2a 켜진 노드는 고를 수 있다");
  eq(offOf([off], "old"), true, "K2b 꺼진 노드는 잠근다 — 줄은 «지금 값» 이라 고른 곳과 열리는 곳이 달라지면 안 된다");
  eq(offOf([noai], "sh"), true, "K2c AI 를 못 띄우는 노드도 잠근다");
  eq(offOf([me], ""), false, "K2d 자동은 늘 고를 수 있다");
  eq(offOf([me], "central"), false, "K2e 중앙은 늘 고를 수 있다");
  //  자동 줄이 적는 이름 = 실제로 열리는 곳. 두 자리가 갈리면 칸이 거짓말을 한다.
  for (const ns of [[], [me], [me, win], [win, me], [shared], [off, shared], [noai, me], [off, noai]]) {
    const to = resolveNodeDefault(ns, "");
    const want = "자동 · " + (to ? "" + ns.find((x) => x.id === to).name : "중앙 컴퓨터");
    eq(label(ns, ""), want, `K2f 자동 줄의 이름 = 규칙이 여는 곳 (${ns.map((x) => x.id).join("+") || "없음"})`);
  }

  // «지금 이 설정이면» — 칸의 title. 종전 [⚙] 창 칸 아래 줄의 사실을 그대로 옮긴다.
  eq(nodeWhere([me, win], ""), "Macbookui-MacBookAir.local 에서 열립니다(켜져 있는 내 컴퓨터).", "K3a 자동 → 내 컴퓨터");
  eq(nodeWhere([shared], ""), "team-box 에서 열립니다(켜져 있는 공유 컴퓨터).", "K3b 자동 → 공유 컴퓨터(«내 컴퓨터» 라 적지 않는다)");
  eq(nodeWhere([off], ""), "중앙 컴퓨터에서 열립니다(켜져 있는 내 컴퓨터가 없습니다).", "K3c 자동 → 중앙");
  eq(nodeWhere([me], NODE_CENTRAL), "중앙 컴퓨터에서 열립니다.", "K3d 중앙을 고름");
  eq(nodeWhere([me, win], "win"), "WIN-PC 에서 열립니다.", "K3e 노드를 고름");
  eq(nodeWhere([me, off], "old"), "old-pc 컴퓨터가 지금 꺼져 있어 자동으로 Macbookui-MacBookAir.local 에서 열립니다.", "K3f 고른 노드가 꺼짐 → 어디로 가는지 말한다");
  eq(nodeWhere([off], "ghost"), "ghost 컴퓨터가 지금 목록에 없어 자동으로 중앙 컴퓨터에서 열립니다.", "K3g 고른 노드가 사라짐");
  eq(nodeWhere([noai], "sh"), "shell-box 컴퓨터가 띄울 수 있는 AI 를 못 찾아 자동으로 중앙 컴퓨터에서 열립니다.", "K3h 고른 노드에 AI 가 안 잡힘");

  // [⚙] 창 저장이 칸에서 고른 실행 컴퓨터를 지우지 않는다(값의 집이 하나라서 생길 수 있는 회귀).
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
  saveRunPrefs({ nodeDefault: "win", harness: "claude" });
  saveSessionDefaults({ mode: "readonly", autoApprove: true, writeVis: "open" });
  eq(runPrefs().nodeDefault, "win", "K4a [⚙] 저장 뒤에도 칸에서 고른 컴퓨터가 남는다");
  eq(runPrefs().mode, "readonly", "K4b [⚙] 저장은 제 값(모드)을 쓴다");
  eq(runPrefs().writeVis, "", "K4c 읽기전용이면 기록 범위를 비운다(종전 규칙 유지)");
}
//  배선 — 칸이 줄 맨 앞에 서고, 바꾸면 그 값의 집에 쓰고, 창에는 그 항목이 없다.
{
  const DEFAULTS = strip(read("web/v2/session-defaults.ts"));
  ok(/el\('div', \{ class: 'v2-run' \}, nodeSel, sep0, provSel,/.test(codeOnly), "K5a 실행 컴퓨터 칸이 줄 맨 앞(제공자 칸 왼쪽)에 선다");
  ok(/sel\('v2-run-node',/.test(codeOnly), "K5b 다른 칸과 같은 셀렉트(v2-run-sel — 같은 글꼴·크기·드롭다운)로 만든다");
  ok(/nodeSel\.addEventListener\('change', \(\) => \{[\s\S]{0,120}saveRunPrefs\(\{ nodeDefault: nodeSel\.value \}\)/.test(codeOnly), "K5c 칸에서 고르면 nodeDefault 에 쓴다");
  ok(/const selects = \[nodeSel, provSel, modelSel, effortSel\]/.test(codeOnly) &&
    /function fit\(\)[\s\S]{0,180}for \(const s of selects\)[\s\S]{0,370}s\.style\.width = width/.test(codeOnly),
  "K5d 칸 폭 = 고른 값 규칙(fit)이 실행 컴퓨터 칸에도 걸린다");
  ok(/if \(opts\?\.chooseAgent\) selects\.push\(agentSel\)/.test(codeOnly), "K5f 새 세션의 담당 선택도 같은 폭 규칙을 쓴다");
  ok(!/nodeDefault|실행 컴퓨터'|HELP\.node/.test(DEFAULTS), "K5e [⚙] 창은 실행 컴퓨터 항목을 더 이상 들고 있지 않다");
}

// ── L. 로그인 — 그 AI 가 로그인된 곳을 먼저(#6237, 상민 2026-12-14 «AI 로그인은 PC 에 한 번 · 중앙은 고를 때 안내») ──────────
//  내 PC 세션은 그 PC 의 평소 로그인으로 돈다(#1541). 노드가 알린 표(logins)와 중앙 컴퓨터의 로그인(want.central)으로 «자동» 의 자리를 정하고,
//  로그인 전인 자리에 «(로그인 필요)» 를 붙인다. 잠그지는 않는다(중앙: [시키기] 때 로그인하러 가기 · 내 PC: 세션 안에서 로그인).
{
  const mac = (logins) => n("mac", { mine: true, online: true, connectedAt: 10, sessions: 3, harnesses: ["claude", "codex", "shell"], ...(logins === undefined ? {} : { logins }) });
  const want = (central, ai = "claude") => ({ ai, label: ai === "claude" ? "Claude" : "ChatGPT", central });
  eq(defaultNodeId([mac({ claude: false })]), "mac", "L1 쓸 AI 를 모르면 종전 규칙(로그인을 보지 않는다)");
  eq(defaultNodeId([mac({ claude: true })], want(false)), "mac", "L2 내 PC 에 그 AI 로그인 → 그 PC");
  eq(defaultNodeId([mac({ claude: false })], want(true)), "", "L3 ★ 내 PC 의 그 AI 는 로그인 전 · 중앙엔 로그인 → 중앙(로그인 화면에서 멈추는 PC 대신)");
  eq(defaultNodeId([mac({ claude: false })], want(false)), "mac", "L4 어디에도 로그인이 없다 → 종전 규칙(내 PC — 세션 안에서 로그인)");
  eq(defaultNodeId([mac({ claude: false })], want(null)), "mac", "L4b 중앙 로그인을 모른다 → 종전 규칙");
  eq(defaultNodeId([mac(undefined)], want(true)), "mac", "L5 로그인 표가 없는 PC(구 번들 · 모름)는 로그인된 것처럼 — 종전과 같다");
  eq(defaultNodeId([mac({ codex: true })], want(true)), "mac", "L5b 그 AI 를 잴 줄 모르는 표 → 모름(로그인 전으로 단정하지 않는다)");
  const shared = n("box", { mine: false, shared: true, online: true, connectedAt: 50, harnesses: ["claude"], logins: { claude: true } });
  eq(nodeAiLogin(shared, "claude"), null, "L6 ★ 공유 컴퓨터의 로그인 표는 내 것이 아니다 — 모름");
  eq(defaultNodeId([mac({ claude: false }), shared], want(true)), "", "L6b 내 PC 는 로그인 전 · 공유 컴퓨터 표는 보지 않는다 · 중앙엔 로그인 → 중앙");
  const two = [n("busy", { mine: true, online: true, sessions: 9, connectedAt: 1, harnesses: ["claude"], logins: { claude: false } }),
    n("idle", { mine: true, online: true, sessions: 0, connectedAt: 1, harnesses: ["claude"], logins: { claude: true } })];
  eq(defaultNodeId(two, want(false)), "idle", "L7 ★ 로그인된 내 PC 가 세션 많은 내 PC 보다 앞선다");
  eq(resolveNodeDefault([mac({ claude: true })], "mac", want(false)), "mac", "L8 사람이 고른 PC 는 그대로(로그인과 무관)");
  eq(resolveNodeDefault([mac({ claude: false })], NODE_CENTRAL, want(false)), "", "L8b 사람이 고른 중앙도 그대로");
  eq(resolveNodeChoice([mac({ claude: false })], "", want(true)).id, "", "L8c 자동 → 규칙(L3)");
  //  문구
  const optT = (nodes, w) => nodeOptions(nodes, w).map((o) => o.t);
  ok(optT([mac({ claude: false })], want(true)).includes("mac (로그인 필요)"), "L9 로그인 전인 내 PC 줄 «(로그인 필요)»");
  ok(optT([mac({ claude: true })], want(false)).includes("중앙 컴퓨터 (로그인 필요)"), "L10 중앙에 로그인이 없으면 중앙 줄 «(로그인 필요)»");
  ok(optT([mac({ claude: true })], want(null)).includes("중앙 컴퓨터"), "L10b 중앙 로그인을 모르면 붙이지 않는다");
  ok(optT([mac(undefined)], want(false)).includes("mac"), "L10c 로그인 표가 없는 PC 는 붙이지 않는다");
  ok(nodeOptions([mac({ claude: false })], want(false)).every((o) => o.off === false), "L11 로그인 전인 자리는 잠그지 않는다(고를 수 있다)");
  eq(optT([mac({ claude: false })], want(true))[0], "자동 · 중앙 컴퓨터", "L12 «자동» 줄이 풀린 자리(L3)를 말한다");
  ok(/로그인이 필요합니다/.test(nodeWhere([mac({ claude: false })], "", want(true))), "L13 중앙으로 풀린 까닭(내 PC 의 그 AI 가 로그인 전)을 말한다");
  ok(/이 컴퓨터의 Claude 로그인은 가져오기에서 할 수 있습니다/.test(nodeWhere([mac({ claude: false })], "mac", want(true))), "L14 고른 PC 가 로그인 전이면 해당 AI와 가져오기를 안내한다");
  ok(/중앙 컴퓨터에 Claude 로그인이 필요합니다/.test(nodeWhere([mac({ claude: true })], NODE_CENTRAL, want(false))), "L15 중앙을 골랐는데 로그인 없음");
  eq(needsLoginAt([mac({ claude: false })], "", want(null)), false, "L16 중앙 로그인 모름 → «필요» 라고 하지 않는다(경계)");
  eq(needsLoginAt([mac({ claude: false })], "mac", null), false, "L16b 쓸 AI 를 모르면 «필요» 라고 하지 않는다");
  eq(needsLoginAt([mac({ codex: false })], "mac", want(false, "claude")), false, "L16c 그 AI 를 잴 줄 모르는 표 → 아니다");
  eq(needsLoginAt([n("mac", { mine: true, online: true, harnesses: ["codex"], logins: { claude: false } })], "mac", want(false, "claude")), false, "L16d 그 PC 에 그 AI 가 안 깔렸다 → 로그인 문제가 아니다");
}

// ── G. 격리 실행(#6707) — 상민 2026-12-23 «앱이나 웹으로 연 세션에 샌드박스를 적용하고, 고를 수도 있게, 기본은 샌드박스» ──
//  한 컴퓨터에 두 자리가 있다: 직접 도는 것(mac)과 그 안의 격리 실행(guest-1, hostNode = mac).
//   · 자동 — 격리 실행. 준비한 뒤에 잠깐 못 쓰면 중앙(말없이 직접 실행으로 바꾸지 않는다)
//   · 아직 없는 것으로 치는 때(직접 실행 그대로) — 처음 준비하는 중 · 사람이 꺼 두었다 · 그 AI 가 거기 없다 · 로그인 전인데 물을 자리가 아니다
//   · 직접 실행 — 사람이 고른 것만(설정값 direct:<id>). 준비하기 전에 고른 컴퓨터(<id>)는 «그 컴퓨터에서» 라서 격리 실행
{
  const { prefNode, prefOption, quietWant } = await import(pathToFileURL(join(root, "public/app/v2/run-prefs.js")).href);
  const native = (o = {}) => n("mac", { name: "맥북", mine: true, online: true, harnesses: ["claude", "grok", "shell"], connectedAt: 1, ...o });
  const guest = (g = {}, o = {}) => n("guest-1", { name: "내 맥 (격리)", mine: true, online: true, harnesses: ["claude", "shell"], connectedAt: 9, guest: { state: "ready", asleep: false, hostNode: "mac", used: true, ...g }, ...o });
  const away = (state, reason = null, used = true) => guest({ state, reason, used }, { online: false });
  const ask = (ai = "claude") => ({ ai, label: "Claude", central: null, ask: true }), quiet = (ai = "claude") => ({ ai, central: null });
  for (const [name, list, want, w] of [
    ["★ 두 자리가 다 켜져 있으면 격리 실행", [native({ sessions: 23, connectedAt: 99 }), guest()], "guest-1"],
    ["쉬는 중이어도 격리 실행(고르면 켜진다)", [native(), guest({ state: "idle", asleep: true })], "guest-1"],
    ["격리 실행뿐이면 그것", [guest({ hostNode: null })], "guest-1"],
    ["직접 도는 쪽이 꺼져 있어도 격리 실행", [native({ online: false }), guest()], "guest-1"],
    ["남의 공유 컴퓨터보다 먼저", [guest(), n("box", { shared: true, mine: false, online: true, connectedAt: 99 })], "guest-1"],
    ["★ 처음 준비하는 동안에는 쓰던 대로 직접 실행", [native(), away("preparing", "download", false)], "mac"],
    ["사람이 꺼 두었으면 직접 실행", [native(), away("off", "disabled")], "mac"],
    ["★ 준비한 뒤에 앱을 껐으면 중앙 — 직접 실행으로 바꾸지 않는다", [native(), away("off", "quit")], ""],
    ["켜지지 않는 것도 중앙", [native(), away("off", "start-failed")], ""],
    ["★ 그때 공유 컴퓨터로 새지 않는다", [native(), away("off", "quit"), n("box", { shared: true, mine: false, online: true, sessions: 99 })], ""],
    ["★ 쓸 AI 를 알아도 같다(중앙 로그인을 모르는 화면)", [native({ logins: { claude: true } }), away("off", "quit"), n("box", { shared: true, mine: false, online: true, harnesses: ["claude"] })], "", quiet()],
    ["내 다른 컴퓨터가 켜져 있으면 거기", [native(), away("off", "quit"), n("pc", { mine: true, online: true, harnesses: ["claude"] })], "pc"],
    ["컴퓨터가 꺼져 있으면 종전 규칙(공유 컴퓨터)", [native({ online: false }), away("off", "quit"), n("box", { shared: true, mine: false, online: true })], "box"],
    ["그 AI 가 격리 실행에 없으면 직접 실행", [native(), guest()], "mac", ask("grok")],
    ["★ 로그인 전이라도 묻는 자리면 격리 실행", [native({ logins: { claude: true } }), guest({}, { logins: { claude: false } })], "guest-1", ask()],
    ["★ 묻지 않는 자리면 로그인된 직접 실행", [native({ logins: { claude: true } }), guest({}, { logins: { claude: false } })], "mac", quiet()],
    ["로그인을 모르면 격리 실행", [native({ logins: { claude: true } }), guest()], "guest-1", quiet()],
    ["옛 서버(used 를 모른다)라도 켜져 있으면 격리 실행", [native(), guest({ used: undefined })], "guest-1"],
  ]) eq(defaultNodeId(list, w), want, `G1 ${name}`);

  const both = [native(), guest()];
  for (const [name, list, pref, id, fell] of [
    ["★ 준비하기 전에 골라 둔 컴퓨터 → 그 안의 격리 실행", both, "mac", "guest-1", null],
    ["★ 직접 실행을 골랐다 → 직접 실행", both, "direct:mac", "mac", null],
    ["격리 실행을 골랐다", both, "guest-1", "guest-1", null],
    ["중앙을 골랐다", both, NODE_CENTRAL, "", null],
    ["직접 실행을 골랐는데 그 노드가 꺼졌다 → 격리 실행, 말한다", [native({ online: false }), guest()], "direct:mac", "guest-1", "맥북 (직접 실행)"],
    ["★ 골라 둔 컴퓨터의 격리 실행을 지금 못 쓴다 → 중앙, 말한다", [native(), away("off", "quit")], "mac", "", "맥북 (분리된 공간에서 실행)"],
    ["격리 실행을 지웠다 → 직접 실행", [native()], "direct:mac", "mac", null],
    ["사람이 꺼 두었다 → 직접 실행", [native(), away("off", "disabled")], "mac", "mac", null],
    ["목록에 없다", both, "direct:gone", "guest-1", "gone"],
  ]) { const r = resolveNodeChoice(list, pref); eq(r.id, id, `G2 ${name}`); eq(r.fellBack?.name ?? null, fell, `G2 ${name} — 알림`); }
  //  자동도 말한다 — 격리 실행을 쓸 수 있었으면 거기서 열렸을 때만
  const pc = n("pc", { mine: true, online: true, harnesses: ["claude"], sessions: 1 });
  for (const [name, list, id, fell] of [
    ["★ 앱을 껐다 → 중앙, 까닭을 말한다", [native({ sessions: 3 }), away("off", "quit")], "", "맥북 (분리된 공간에서 실행)/resting"],
    ["내 다른 컴퓨터로 갔을 때도 말한다", [native({ sessions: 3 }), away("off", "quit"), pc], "pc", "맥북 (분리된 공간에서 실행)/resting"],
    ["앞에 있는 다른 컴퓨터에서 여는 사람에게는 말하지 않는다", [native({ sessions: 3 }), away("off", "quit"), { ...pc, here: true }], "pc", null],
    ["처음 준비하는 동안에는 말하지 않는다", [native(), away("preparing", "download", false)], "mac", null],
    ["켜져 있으면 말하지 않는다", both, "guest-1", null],
  ]) { const r = resolveNodeChoice(list, ""); eq(r.id, id, `G2b ${name}`); eq(r.fellBack ? `${r.fellBack.name}/${r.fellBack.why}` : null, fell, `G2b ${name} — 알림`); }
  ok(/pc 에서 열립니다\(맥북 \(분리된 공간에서 실행\) 컴퓨터를 지금 쓸 수 없습니다\)/.test(nodeWhere([native({ sessions: 3 }), away("off", "quit"), pc], "")), "G2c 다른 컴퓨터로 간 까닭도 칸이 말한다");
  {
    const out = guest({}, { logins: { claude: false } }), list = [native({ logins: { claude: true } }), out], want = quietWant(list, "guest-1", "claude");
    eq(resolveNodeChoice(list, "", want).id, "mac", "G2d ★ 로그인을 묻지 않는 화면은 로그인된 직접 실행으로 다시 고른다");
    eq([quietWant(both, "guest-1", "claude"), quietWant(list, "mac", "claude"), quietWant(list, "", "claude"), quietWant(list, "guest-1", "codex")].join("|"), "|||", "G2e 로그인을 모르거나, 격리 실행이 아니거나, 다른 AI 면 그대로다");
  }
  eq(["", "central", "mac", "direct:mac"].map(prefNode).join(), ",central,mac,mac", "G3 서버에는 노드 번호만 보낸다");
  eq(["", "central", "mac", "direct:mac", "guest-1", "gone"].map((x) => prefOption(both, x)).join("|"), "|central|guest-1|direct:mac|guest-1|", "G4 ★ 골라 둔 값이 칸에 그대로 보인다(값과 선택지가 갈라지지 않는다)");
  eq(prefOption([native(), away("off", "disabled")], "mac"), "direct:mac", "G4b 꺼 두었으면 직접 실행이 보인다");
  eq(prefOption([native()], "mac"), "mac", "G4c 격리 실행이 없는 컴퓨터는 종전 그대로");
  //  앱의 자료를 지우고 다시 설치하면 같은 컴퓨터에 옛 격리 실행이 하나 더 남는다(2026-12-23 QA 실기기).
  const stale = n("guest-0", { name: "내 맥 (격리)", mine: true, online: false, harnesses: ["claude", "shell"], guest: { state: "idle", asleep: false, hostNode: "mac", used: true } });
  for (const list of [[stale, native(), guest()], [guest(), native(), stale]]) { eq(resolveNodeChoice(list, "mac").id, "guest-1", "G4d ★ 옛것이 남아 있어도 켜져 있는 격리 실행을 고른다"); eq(defaultNodeId(list), "guest-1", "G4d 자동도 같다"); }
  const opts = nodeOptions(both).map((o) => [o.v, o.t]);
  eq(JSON.stringify(opts), JSON.stringify([["", "자동 · 맥북 (분리된 공간에서 실행)"], ["central", "중앙 컴퓨터"], ["guest-1", "맥북 (분리된 공간에서 실행)"], ["direct:mac", "맥북 (직접 실행)"]]), "G5 ★ 두 자리를 나란히, 같은 이름으로, 격리 실행을 앞에");
  eq(nodeOptions([native()]).map((o) => o.t).join("|"), "자동 · 맥북|중앙 컴퓨터|맥북", "G5b 격리 실행이 없으면 «직접 실행» 이라는 말도 없다");
  for (const o of nodeOptions(both)) if (o.v && o.v !== NODE_CENTRAL) eq(resolveNodeChoice(both, o.v).fellBack, null, `G5c 고른 자리에서 열린다 — ${o.v}`);
  ok(/분리된 공간에서 실행\) 컴퓨터를 지금 쓸 수 없습니다\).*직접 실행을 고르세요/.test(nodeWhere([native(), away("off", "quit")], "")), "G6 ★ 자동이 중앙으로 간 까닭과 고를 길을 말한다");
  ok(!/분리된 공간/.test(nodeWhere([native(), away("preparing", "download", false)], "")), "G6b 처음 준비하는 중에는 그 말을 하지 않는다");

  const optOf = (node, w) => nodeOptions([node], w).find((o) => o.v === node.id);
  ok(/쉬는 중/.test(optOf(guest({ state: "idle", asleep: true })).t) && optOf(guest({ state: "idle", asleep: true })).off === false, "G7 꺼 둔 격리 실행은 고를 수 있고 그렇다고 말한다");
  ok(/켜는 중/.test(optOf(guest({ state: "preparing", reason: "starting", asleep: true })).t) && optOf(guest({ state: "preparing", reason: "starting", asleep: true })).off === false, "G7b ★ 켜지는 중인 것도 고를 수 있다(잇달아 연 두 번째 세션이 중앙으로 가지 않는다)");
  for (const [state, text] of [["preparing", "준비 중"], ["needs-consent", "준비 필요"], ["needs-reboot", "재시작 필요"], ["unsupported", "쓸 수 없음"], ["off", "지금 꺼짐"]]) {
    const o = optOf(away(state));
    ok(o.t.includes(text) && o.off === true, `G8 ${state} 는 고를 수 없고 까닭을 말한다`);
    eq(resolveNodeChoice([away(state)], "guest-1").id, "", `G9 ${state} 인 자리를 골라 두었어도 중앙에서 열린다`);
  }
  ok(/로그인 필요/.test(optOf(guest({ state: "idle", asleep: true }, { logins: { claude: false } }), { ai: "claude", central: true }).t), "G10 꺼져 있어도 로그인이 없으면 그것을 먼저 말한다");
  //  컴퓨터가 여러 대 — 어느 컴퓨터인지는 종전 규칙대로 고르고, 그 안에서 격리 실행을 쓴다.
  const other = (o = {}) => n("guest-2", { name: "집 PC (격리)", mine: true, online: true, harnesses: ["claude"], sessions: 7, connectedAt: 99, guest: { state: "ready", asleep: false, hostNode: null, used: true }, ...o });
  eq(defaultNodeId([other(), native({ sessions: 23 }), guest()]), "guest-1", "G11 ★ 세션이 많은 컴퓨터가 먼저다(직접 실행의 세션도 센다)");
  eq(defaultNodeId([other(), native({ sessions: 3 }), guest()]), "guest-2", "G11b 다른 컴퓨터에 더 많으면 그쪽");
  eq(defaultNodeId([other(), native(), guest({ state: "idle", asleep: true }, { here: true })]), "guest-1", "G12 앞에 있는 컴퓨터가 먼저다(다른 컴퓨터에 세션이 더 많아도)");
  eq(defaultNodeId([other({ logins: { claude: true } }), guest({ hostNode: null }, { here: true, logins: { claude: false } })], quiet()), "guest-2", "G13 묻지 않는 자리에서는 로그인된 내 컴퓨터");
}

// ── H. 앞에 있는 컴퓨터의 표가 실제 목록에 달리나 — 서버의 답과 앱의 답을 흉내 내어 읽는 길 그대로 지난다(#6707) ──
{
  const { refreshNodes, runNodes } = await import(pathToFileURL(join(root, "public/app/v2/run-picker.js")).href);
  const g = (id, sessions) => ({ id, name: id, mine: true, online: true, harnesses: ["claude"], sessions, connectedAt: sessions, guest: { state: "ready", asleep: false } });
  const seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response(JSON.stringify({ harnesses: [], nodes: [g("there", 9), g("here", 0)], members: [] }), { status: 200, headers: { "content-type": "application/json" } }); };
  let node = null;
  globalThis.livelyDesktop = { guest: { state: async () => ({ available: true, node }), enable: async () => ({}) } };
  eq(defaultNodeId(await runNodes()), "there", "H1 아직 준비하지 않은 컴퓨터에는 표가 없다");
  node = "here";
  eq(defaultNodeId(await refreshNodes()), "here", "H2 준비를 마치면 다음에 읽을 때 이 컴퓨터가 먼저다");
  ok(seen.some((u) => u.includes("only=nodes")), "H3 노드만 다시 읽는 길을 지났다");
  globalThis.livelyDesktop = { guest: { state: async () => { throw new Error("앱이 답하지 않음"); }, enable: async () => ({}) } };
  eq(defaultNodeId(await refreshNodes()), "there", "H4 앱이 답하지 않아도 목록은 그대로 쓴다");
  delete globalThis.livelyDesktop;
}

console.log(`\n${pass} assertions passed`);
