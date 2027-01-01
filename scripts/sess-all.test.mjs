// #4158 — [AI 세션] 구역 재구성: 사이드바 = 프로젝트 리스트 · 가운데 = 전체 세션 목록 · 줄을 누르면 홈에서 연다.
//
//  회의 #3977(2026-09-14) 결정 원문:
//   · «AI 세션 탭과 홈 사이드바는 한 로직으로 통일. X = 치운 세션(언제든 다시 열기)»
//   · «AI 세션 탭 = 전체 세션 풀스크린 조회. 중복 세션 사이드바 제거, 사이드바엔 프로젝트 리스트(클릭 → 그 안 세션 필터)»
//   · P1-4 «AI 세션 탭 재구성: 세션 사이드바 → 프로젝트 리스트 사이드바, 풀스크린 목록, 세션 클릭 시 홈으로 이동, 날짜/사람 필터»
//  2026-09-21 원준 «AI 세션 사이드바 제거는 결정했는데 매니지드에 아직 안 보인다» — 커밋이 없었다. 이 파일이 그 결정을 잠근다.
//
//  V — 거르기 잣대(web/lib/sess-all.ts)를 값으로.  S — 사이드바·가운데·셸이 실제로 그 잣대와 **홈과 같은 판정·같은 문**을 지나는지 소스로.
//  ⚠ 단언을 하나씩 끝까지 센다(첫 실패에서 멈추지 않는다) — 수정 전 코드(origin/main)에서 V·S 전부 빨간불인 것을 확인했다.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
//  주석은 빼고 본다 — 머리말에 적힌 낱말이 단언을 통과시키면 그 시험은 아무것도 안 잡는다.
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
/** 함수 하나만 잘라 본다 — 시작을 못 찾으면 빈 문자열(그 단언이 빨간불이 된다). */
const cut = (src, from, to) => { const a = src.indexOf(from); if (a < 0) return ""; const b = to ? src.indexOf(to, a + 1) : -1; return src.slice(a, b > a ? b : undefined); };

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}`); } };
const eq = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), `${name}${JSON.stringify(got) === JSON.stringify(want) ? "" : ` — got ${JSON.stringify(got)}`}`);

// ───────────────────────── V. 거르기 잣대 (web/lib/sess-all.ts) ─────────────────────────
let lib = null;
try { lib = await import(pathToFileURL(join(root, "public/app/lib/sess-all.js")).href); } catch { /* 없으면 아래 V0 가 빨간불 */ }
ok(!!lib, "V0 잣대가 잎 모듈(lib/sess-all.ts)에 있다 — 화면 코드 안에 있으면 시험할 데가 없다");
if (lib) {
  const { inProjPick, selectAllSess, ownerCounts } = lib;
  const { inPastPeriod } = await import(pathToFileURL(join(root, "public/app/lib/past-sess.js")).href);
  const DAY = 86_400_000;
  const NOW = new Date(2026, 8, 23, 12, 0, 0).getTime();   // 낮 — 「오늘」 경계가 자정이다
  const S = (id, o = {}) => ({ id, projectId: 1, trashedAt: null, lastSeen: NOW - 60_000, owner: "me", ...o });
  const rows = [
    S("a"),                                                   // 내 것 · 프로젝트 1 · 방금
    S("b", { projectId: null, lastSeen: NOW - 2 * DAY }),     // 내 것 · 프로젝트 없음 · 이틀 전
    S("c", { owner: "u2", lastSeen: NOW - 40 * DAY }),        // 남의 것 · 프로젝트 1 · 40일 전
    S("d", { projectId: 2, owner: "u2", lastSeen: NOW - 3 * 60_000 }),
    S("e", { trashedAt: "2026-09-20T00:00:00Z" }),            // 휴지통
    S("f", { projectId: 0, owner: "u3", lastSeen: NOW - 5 * DAY }),   // 프로젝트 id 0 = 없음
  ];
  const Q = (o = {}) => ({ proj: null, period: "all", owner: "", now: NOW, ...o });
  const ids = (xs) => xs.map((x) => x.id);

  ok(inProjPick(7, null) && inProjPick(null, null), "V1 null = 전체 — 어느 프로젝트든 든다");
  ok(inProjPick(null, 0) && inProjPick(0, 0) && inProjPick(undefined, 0) && !inProjPick(3, 0),
    "V2 ★0 은 «프로젝트 없음» 묶음이다 — 빈 값이 아니다(null 만 «전체»)");
  ok(inProjPick(3, 3) && !inProjPick(4, 3) && !inProjPick(null, 3), "V3 그 밖의 값은 그 프로젝트만");

  eq(ids(selectAllSess(rows, Q())), ["a", "d", "b", "f", "c"], "V4 전체 — 휴지통만 빼고 **최근 순**(남의 것·지난 것도 싣는다)");
  eq(ids(selectAllSess(rows, Q({ proj: 1 }))), ["a", "c"], "V5 프로젝트 1 만");
  eq(ids(selectAllSess(rows, Q({ proj: 0 }))), ["b", "f"], "V6 «프로젝트 없음» — null 과 0 을 같은 묶음으로 센다");
  eq(ids(selectAllSess(rows, Q({ owner: "me" }))), ["a", "b"], "V7 사람 = 나");
  eq(ids(selectAllSess(rows, Q({ owner: "u2" }))), ["d", "c"], "V8 사람 = 그 사람");
  eq(ids(selectAllSess(rows, Q({ period: "today" }))), ["a", "d"], "V9 기간 = 오늘");
  eq(ids(selectAllSess(rows, Q({ period: "older" }))), ["c"], "V10 기간 = 30일 이전");
  ok(["today", "week", "month", "older"].every((p) => {
    const want = rows.filter((r) => !r.trashedAt && inPastPeriod(r.lastSeen, NOW, p)).map((r) => r.id).sort().join();
    return ids(selectAllSess(rows, Q({ period: p }))).sort().join() === want;
  }), "V11 ★기간의 자는 「지난 세션」과 **같은 함수**(past-sess inPastPeriod) — 두 화면이 «7일 이내» 를 다르게 세지 않는다");
  eq(ids(selectAllSess(rows, Q({ proj: 1, owner: "u2", period: "month" }))), [], "V12 세 축은 AND 다");
  eq(selectAllSess(null, Q()), [], "V13 목록이 없어도 빈 결과");

  eq(ownerCounts(rows, Q()), [{ key: "me", n: 2 }, { key: "u2", n: 2 }, { key: "u3", n: 1 }],
    "V14 사람 칸 — 나 먼저, 나머지는 많은 순(휴지통은 안 센다)");
  eq(ownerCounts(rows, Q({ proj: 2 })), [{ key: "u2", n: 1 }], "V15 사람 칸은 걸린 프로젝트 **안에서** 센다");
  eq(ownerCounts(rows, Q({ proj: 2, owner: "u3" })), [{ key: "u2", n: 1 }, { key: "u3", n: 0 }],
    "V16 ★고른 사람은 0 이어도 칸이 남는다 — 사라지면 걸린 거르개를 끌 길이 없다");

  // ── #5579 — 연 주체 축: 사람이 연 세션 / AI · 예약 작업이 연 세션 ──
  const mrows = [...rows, S("w1", { machine: true }), S("w2", { machine: true, projectId: null, owner: "u2", lastSeen: NOW - 2 * DAY })];
  eq(ids(selectAllSess(mrows, Q())), ["a", "d", "b", "f", "c"], "MA1 ★★ 기본 보기 — AI가 연 세션은 빠진다(machine 칸이 없는 줄은 사람이 연 것)");
  eq(ids(selectAllSess(mrows, Q({ machine: false }))), ["a", "d", "b", "f", "c"], "MA1 false 도 기본과 같다");
  eq(ids(selectAllSess(mrows, Q({ machine: true }))), ["w1", "w2"], "MA2 ★ 칩을 켜면 AI가 연 세션만 — 섞어 보지 않는다");
  eq(ids(selectAllSess(mrows, Q({ machine: true, owner: "me", proj: 1 }))), ["w1"], "MA3 다른 축과 AND 다");
  eq(ownerCounts(mrows, Q()), [{ key: "me", n: 2 }, { key: "u2", n: 2 }, { key: "u3", n: 1 }], "MA4 사람 칸도 지금 보는 쪽만 센다(기본 보기엔 AI가 연 세션이 안 든다)");
  eq(ownerCounts(mrows, Q({ machine: true })), [{ key: "me", n: 1 }, { key: "u2", n: 1 }], "MA4 칩을 켜면 그쪽만 센다");
}

// ───────────────────────── S. 배선 — 사이드바 · 가운데 · 셸 ─────────────────────────
const SIDE = read("web/v2/side.ts");
const MAIN = read("web/v2/main.ts");
const SCREEN = read("web/v2/sess-all-screen.ts");

// S1 — 사이드바는 프로젝트 리스트다(세션 줄을 한 벌 더 그리지 않는다).
const rs = code(cut(SIDE, "function renderSessions(): void {", "\n// ══ [확인할 것] 구역"));
ok(rs.length > 0 && !/sessAsInst\(/.test(rs) && !/appListKids\(/.test(rs),
  "S1 ★[AI 세션] 사이드바가 세션 줄을 그리지 않는다 — «중복 세션 사이드바 제거»");
//  #4233 2안 — 사이드바는 거르개 자리 그대로(회의 #3977)이고, 줄은 기준의 묶음 카드 × 프로젝트다(재료 · 순서는 lib 의 sideCards · projectLines).
ok(/const cards = sideCards\(items, sc\.by, now, rankOf\);/.test(rs) && /const lines = projectLines\(items\);/.test(rs) && /text: '전체'/.test(rs),
  "S2 줄은 「전체」 · 기준의 묶음 카드 · 카드 안 프로젝트 — 재료 · 순서는 lib(sideCards · projectLines) 한 벌");
ok(/const pick = \(next: SessScope, keepDrawer = false\): void => \{ setSessScope\(next\); redraw\(\); hooks\.onSessProject\?\.\(\{ keepDrawer \}\); \};/.test(rs)
  && /'aria-pressed': String\(on\)/.test(rs) && /\(on \? ' on' : ''\)/.test(rs) && /'aria-pressed': String\(headOn\)/.test(rs),
  "S3 줄 · 카드 머리를 누르면 거르개를 바꾸고 셸에 알린다 — 고른 줄 · 카드는 눈에 보이게(.on · aria-pressed)");
const SCOPE = read("web/v2/sess-scope.ts");
ok(/export function sessScope\(\): SessScope \{ return cur; \}/.test(SCOPE) && /let cur: SessScope = \{ \.\.\.SESS_SCOPE0 \};/.test(SCOPE)
  && !/(localStorage|shellPrefStore|deviceStore|saveSet)/.test(code(SCOPE)),
  "S4 고른 것(기준 · 카드 · 줄)은 sess-scope 한 자리이고 기억하지 않는다(페이지 수명 — 새로 열면 늘 시간별 · 전체)");

// S5 — 가운데: `#/app/terminal`(레일 착지·런치패드 「AI 세션」)을 셸이 직접 그린다.
const render = code(cut(MAIN, "async function renderRoute", "\nfunction markActive"));
ok(/if \(isSessAllRoute\(tab\.route\)\) \{\s*paintSessAll\(tab\);/.test(render),
  "S5 ★[AI 세션]의 가운데가 전체 세션 목록이다 — 액자에 실은 클래식 세션 관리가 아니다");
ok(/const isSessAllRoute = \(route: string\): boolean => routeKey\(route\) === 'app:terminal';/.test(MAIN)
  && /sec === 'sess' \? '#\/app\/terminal'/.test(MAIN),
  "S6 구역 착지 주소(sectionRoute)가 바로 그 화면이다");
ok(/\n  if \(isSessAllRoute\(at\.route\)\) paintSessAll\(at\);/.test(cut(MAIN, "async function syncShell", "\nlet sideSoon")),
  "S7 8초 결(syncShell)이 그 화면을 같은 값으로 다시 그린다 — 상태 점·치움이 따라온다");

// S8 — 홈과 한 자: 판정 재료·판정 함수가 홈 사이드바(sideInstances ①)와 같다.
const paint = code(cut(MAIN, "function paintSessAll(", "\nfunction repaintSessAll"));
const sideI = code(cut(MAIN, "function sideInstances(): SideInstance[] {", "async function closeSideRow(key: string)"));
ok(/const facts = homeVisFacts\(Date\.now\(\)\);/.test(paint) && /homeRowVerdict\(s, facts\)/.test(paint)
  && /const facts = homeVisFacts\(now\);/.test(sideI) && /const verdict = homeRowVerdict\(s, facts\);/.test(sideI) && /verdictStands\(verdict\)/.test(sideI),
  "S8 ★«홈에 서 있나 · 치웠나» 는 홈과 **같은 재료(homeVisFacts)·같은 함수(homeRowVerdict)** 로 잰다 — 판정이 두 벌이 아니다");
ok(/verdict: \(s\) => \(s\.owned && !isTrashedSess\(s\) \? homeRowVerdict\(s, facts\) : null\)/.test(paint),
  "S9 남의 세션은 재지 않는다 — 홈 ① 이 세우는 것도 내 세션뿐이다");

// S10 — 줄을 누르면 홈에서 연다: 홈 사이드바 행과 같은 문(openSideRow) + 구역을 홈으로.
ok(/onOpen: \(s\) => \{ setRailSection\('home', \{ navigate: false \}\); openSideRow\('sess:' \+ s\.id, '#\/s\/' \+ encodeURIComponent\(s\.id\)\); \}/.test(paint)
  && /onActivateInstance: openSideRow,/.test(MAIN),
  "S10 ★«세션 클릭 시 홈으로 이동» — 홈 사이드바 행이 부르는 그 함수(openSideRow)로 열고, 구역을 홈으로 옮긴다");
// S11 — 치우기 = 홈의 × 와 같은 함수.
ok(/onDismiss: \(s\) => \{ const done = closeSideRow\('sess:' \+ s\.id\);/.test(paint)
  && /onCloseInstance: \(key\) => \{ void closeSideRow\(key\); \}/.test(MAIN),
  "S11 ★«X = 치운 세션» — 목록의 치우기는 홈의 × 가 부르는 그 함수(closeSideRow → 서버 정본 치움)다");
// S12 — 사이드바가 프로젝트를 고르면 가운데가 따라온다.
const show = code(cut(MAIN, "function showSessAll(", "\n/**"));
ok(/onSessProject: showSessAll,/.test(MAIN) && /paintSessAll\(hit\)/.test(show) && /location\.hash = sectionRoute\('sess'\)/.test(show)
  && /mobile\?\.closeAll\(\)/.test(show),
  "S12 프로젝트 줄 → 가운데 목록을 그 값으로 다시(없으면 그리로 · 폰이면 서랍을 닫는다)");
ok(/if \(opts\?\.keepDrawer && activeKey\(\) !== 'app:terminal'\) return;\n[^]*tabsApi\.find\(/.test(show),
  "S12b 에이전트의 다른 화면에 남은 목록에서 묶는 기준만 바꾸면 보던 화면에 머문다(#6933)");

// S13 — 가운데 목록 자신.
//  #4865 — 표(열 머리 · 묶음 머리 · 행 · 접기 · 거르개)는 v2/sess-table.ts 로 옮겨 프로젝트 보드 「리스트」 뷰와 같이 쓴다 — 둘을 함께 본다.
const TABLE = read("web/v2/sess-table.ts");
const all = code(cut(SCREEN, "export function renderSessAll(") + "\n" + TABLE);
ok(/selectAllSess\(items, q\)/.test(all) && /ownerCounts\(items, q\)/.test(all),
  "S13 가운데 목록은 잎 모듈의 잣대로 거른다(프로젝트 · 기간 · 사람)");
ok(/PAST_PERIODS\.map/.test(all) && /'data-pick': 'period'/.test(all) && /'data-pick': 'owner'/.test(all),
  "S14 ★날짜·사람 고르개가 있다 — 기간은 「지난 세션」과 같은 표(PAST_PERIODS)");
ok(/owner: isMineSess\(s\) \? 'me'/.test(all), "S15 «나» 의 판정은 views.ts isMineSess 한 벌이다");
ok(/hooks\.verdict\(it\.s\) === 'dismissed' \? el\('span', \{ class: 'v2-bin-tag', text: '치움'/.test(all) && /v && verdictStands\(v\)/.test(all),
  "S16 치운 세션은 「치움」 꼬리표로 그대로 서고, 치우기는 홈에 서 있는 줄에만 — 홈 판정(verdictStands)으로 가른다");
ok(/hooks\.onOpen\(s\)/.test(all) && !/window\.open|openSessionWindow|terminalUrl/.test(all),
  "S17 줄을 누르면 셸의 문(hooks.onOpen)으로만 연다 — 새 터미널 창을 따로 열지 않는다");
//  #5579 — 「AI가 연 세션」 칩: 줄마다 연 주체를 싣고, 칩이 그 축을 바꾸고, 수는 같은 잣대로 센다. 그 줄은 «왜 열렸나» 를 단다.
ok(/const machine = isMachineOpened\(s\);/.test(all) && /machine: ui\.machine \}/.test(all) && /selectAllSess\(items, \{ \.\.\.q, machine: true \}\)\.length/.test(all),
  "S18 ★ 가운데 목록 — 줄마다 연 주체(isMachineOpened)를 싣고 칩 상태로 거른다 · 칩의 수는 같은 잣대로 센다");
ok(/'data-pick': 'machine'/.test(all) && /AI가 연 세션 \$\{\(o\.machineCount \|\| 0\)\.toLocaleString\('en-US'\)\}/.test(all) && /o\.machineCount === undefined \? null/.test(all),
  "S19 「AI가 연 세션」 칩 — 수를 받은 자리에만 선다(프로젝트 보드엔 없다)");
ok(/o\.machineCount \|\| ui\.machine \? el\('option', \{ value: AI_OPENED/.test(TABLE) && /if \(v === AI_OPENED\) \{ ui\.machine = true; ui\.owner = ''; \} else \{ if \(ui\.machine && !ui\.owner\) ui\.machine = false; ui\.owner = v; \}/.test(TABLE)
  && /\.v2-sa-tools > \.v2-sa-chip\.mach \{ display: none; \}/.test(read("public/styles/91-controls.css")),
  "S19b 휴대폰은 칩 대신 「사람」 고르기의 마지막 줄로 켜고 끈다(#6920)");
ok(/it\.machine \? el\('span', \{ class: 'v2-sa-why', text: machineOpenedWhy\(it\.s\)/.test(all), "S20 AI가 연 세션 줄은 위탁과 보조 세션 모두 «왜 열렸나» 한 줄을 단다");


// ───────────────────────── #4233 안 A — 묶기 · 상태 거르개 · 「지금 볼 것」 카드 · 이름 없는 세션 · 배선 ─────────────────────────
//  사양: 원준 2026-09-25 «안 A 좋아 · 매니지드까지» + «날짜 말고 사람으로 묶거나 다른 옵션들로도». 엣지 표 G1–G9 · F1–F3 · C1–C3 · U1–U2 · W1 한 행에 단언 하나 이상.
if (lib) {
  const { groupAllSess, dayBucket, selectAllSess, ownerCounts, sortAllSess, nextSessSort } = lib;
  ok(typeof groupAllSess === "function" && typeof sortAllSess === "function" && typeof dayBucket === "function", "A0 묶기 · 정렬 잣대가 잎 모듈에 있다");
  if (typeof groupAllSess === "function" && typeof sortAllSess === "function" && typeof dayBucket === "function") {
    const NOW = new Date(2026, 8, 25, 15, 0, 0).getTime();
    const at = (d, h = 12, m = 0, sec = 0) => new Date(2026, 8, 25 - d, h, m, sec).getTime();
    const R = (id, o = {}) => ({ id, projectId: 1, trashedAt: null, lastSeen: at(0), owner: "me", stateKey: "idle", ...o });
    const RANK = { waiting: 0, done: 1, busy: 2, idle: 3, offline: 4 };
    const rank = (k) => (k in RANK ? RANK[k] : 99);
    const keys = (gs) => gs.map((g) => g.key);
    const flat = (gs) => gs.flatMap((g) => g.rows.map((r) => r.id)).sort().join();

    const days = [R("now", { lastSeen: NOW - 60_000 }), R("y", { lastSeen: at(1, 23, 59) }), R("two", { lastSeen: at(2) }), R("old", { lastSeen: at(40) })];
    eq(keys(groupAllSess(days, "day", NOW, rank)), ["오늘", "어제", "이번 주", "이전"], "G1 날짜 묶기 — 오늘 → 어제 → 이번 주 → 이전");
    eq([dayBucket(at(0, 0, 0, 0), NOW), dayBucket(at(1, 23, 59, 59), NOW)], ["오늘", "어제"], "G2 경계 — 오늘 00:00 정각은 오늘, 어제 23:59:59 는 어제");
    eq([dayBucket(at(6), NOW), dayBucket(at(7), NOW)], ["이번 주", "이전"], "G3 경계 — 6일 전은 이번 주, 7일 전은 이전");

    const projs = [R("p2", { projectId: 2, lastSeen: at(0, 14) }), R("n0", { projectId: 0, lastSeen: at(0, 14, 30) }), R("p1", { projectId: 1, lastSeen: at(0, 13) }),
      R("nn", { projectId: null, lastSeen: at(0, 12) }), R("p1b", { projectId: 1, lastSeen: at(0, 11) })];
    const pg = groupAllSess(projs, "project", NOW, rank);
    eq(keys(pg), ["2", "1", "0"], "G4 프로젝트 묶기 — 최근 순, null 과 0 은 한 묶음이고 가장 최근이어도 맨 끝");
    eq(pg[2].rows.map((r) => r.id), ["n0", "nn"], "G4b «프로젝트 없음» 묶음에 null · 0 이 함께 든다");

    const own = [R("u3a", { owner: "u3" }), R("u2a", { owner: "u2" }), R("me1", { owner: "me" }), R("u3b", { owner: "u3" }), R("u2b", { owner: "u2" })];
    eq(keys(groupAllSess(own, "owner", NOW, rank)), ["me", "u2", "u3"], "G5 사람 묶기 — 나 맨 앞, 같은 수면 id 순");

    const sts = [R("i", { stateKey: "idle" }), R("x", { stateKey: "mystery" }), R("b", { stateKey: "busy" }), R("w", { stateKey: "waiting" })];
    eq(keys(groupAllSess(sts, "state", NOW, rank)), ["waiting", "busy", "idle", "mystery"], "G6 상태 묶기 — 순위 순, 모르는 상태는 맨 끝");

    const mix = [...days, ...projs, ...own, ...sts];
    const want = mix.map((r) => r.id).sort().join();
    ok(["day", "project", "owner", "state"].every((by) => flat(groupAllSess(mix, by, NOW, rank)) === want), "G7 ★묶기를 바꿔도 행 집합은 같다(묶기는 거르지 않는다)");
    ok(["day", "project", "owner", "state"].every((by) => groupAllSess([], by, NOW, rank).length === 0 && groupAllSess(null, by, NOW, rank).length === 0), "G8 행이 없거나 null 이면 빈 배열");
    const none = groupAllSess(mix, "none", NOW, rank);
    eq([none.length, none[0] && none[0].key, none[0] && none[0].rows.map((r) => r.id).join()], [1, "", mix.map((r) => r.id).join()],
      "G10 ★묶지 않음 — 묶음 하나에 전부, 들어온 순서(최근 순) 그대로");
    ok(groupAllSess([], "none", NOW, rank).length === 0 && groupAllSess(null, "none", NOW, rank).length === 0, "G11 묶지 않음 + 행 없음 — 묶음도 없다(빈 머리가 서지 않는다)");
    eq(groupAllSess([R("a", { lastSeen: at(0, 14) }), R("b", { lastSeen: at(0, 13) }), R("c", { lastSeen: at(0, 12) })], "project", NOW, rank)[0].rows.map((r) => r.id),
      ["a", "b", "c"], "G9 묶음 안 순서는 들어온 순서(최근 순) 그대로");

    const Q = (o = {}) => ({ proj: null, period: "all", owner: "", now: NOW, ...o });
    const fr = [R("mw", { stateKey: "waiting" }), R("ow", { owner: "u2", stateKey: "waiting" }), R("mb", { stateKey: "busy", lastSeen: at(0, 11) })];
    eq(selectAllSess(fr, Q({ state: "" })).map((r) => r.id).sort(), ["mb", "mw", "ow"], "F1 상태 거르개 '' 는 거르지 않는다");
    eq(selectAllSess(fr, Q({ state: "waiting", owner: "me" })).map((r) => r.id), ["mw"], "F2 상태 거르개와 사람 거르개는 AND");
    eq(ownerCounts(fr, Q({ state: "waiting" })), [{ key: "me", n: 1 }, { key: "u2", n: 1 }], "F3 사람 칸 숫자는 상태 거르개가 걸린 채로 센다(고른 뒤 줄 수와 같다)");

    //  ── #4233 3판 — 열 머리 정렬(원준 2026-09-27 «클릭업 참고»). 묶는 기준은 그대로, 묶음 안 줄만 다시 센다. ──
    const F = (r) => ({ name: r.name || r.id, proj: r.projName || "", owner: r.owner, rank: rank(r.stateKey), made: r.made || 0, seen: Number(r.lastSeen) || 0 });
    const sr = [
      { id: "b", name: "나무", projName: "가", owner: "me", stateKey: "busy", lastSeen: at(0, 9), made: 300 },
      { id: "a", name: "가지", projName: "다", owner: "u2", stateKey: "waiting", lastSeen: at(0, 11), made: 100 },
      { id: "c", name: "다리", projName: "나", owner: "me", stateKey: "done", lastSeen: at(0, 10), made: 0 },
    ];
    eq(sortAllSess(sr, null, F).map((r) => r.id), ["b", "a", "c"], "S1 고른 정렬이 없으면 넘어온 순서 그대로(기본은 최근 활동 순)");
    eq(sortAllSess(sr, { key: "name", dir: "asc" }, F).map((r) => r.id), ["a", "b", "c"], "S2 이름 오름차순(가지 · 나무 · 다리)");
    eq(sortAllSess(sr, { key: "name", dir: "desc" }, F).map((r) => r.id), ["c", "b", "a"], "S3 이름 내림차순");
    eq(sortAllSess(sr, { key: "proj", dir: "asc" }, F).map((r) => r.id), ["b", "c", "a"], "S4 프로젝트 이름순 — 표에 그려진 그 글자로 센다");
    eq(sortAllSess(sr, { key: "state", dir: "asc" }, F).map((r) => r.id), ["a", "c", "b"], "S5 ★상태는 상태 순위로(확인 필요 0 → 작업 완료 1 → 작업 중 2) — 0 을 «없는 값» 으로 떨구지 않는다");
    eq(sortAllSess(sr, { key: "made", dir: "asc" }, F).map((r) => r.id), ["a", "b", "c"], "S6 ★생성 시각 오름차순 — 모르는 시각(0)은 맨 뒤");
    eq(sortAllSess(sr, { key: "made", dir: "desc" }, F).map((r) => r.id), ["b", "a", "c"], "S7 ★내림차순에서도 모르는 시각은 맨 뒤");
    eq(sortAllSess(sr, { key: "seen", dir: "asc" }, F).map((r) => r.id), ["b", "c", "a"], "S8 마지막 활동 오름차순");
    eq([nextSessSort(null, "name"), nextSessSort({ key: "name", dir: "asc" }, "name"), nextSessSort({ key: "name", dir: "desc" }, "name"), nextSessSort({ key: "name", dir: "desc" }, "seen")],
      [{ key: "name", dir: "asc" }, { key: "name", dir: "desc" }, null, { key: "seen", dir: "asc" }],
      "S9 ★머리를 누를 때마다 오름 → 내림 → 기본, 다른 열은 그 열 오름차순부터");
    eq(sortAllSess(null, { key: "name", dir: "asc" }, F), [], "S10 줄이 없으면 빈 목록");
    //  ── #4233 2안 — 리스트 묶기 · 카드 거르기 · 사이드바 카드 · 본문 기준 · 고른 것 풀기(엣지 표 L · K · F · C · M · S) ──
    const { sessGroupKey, sideCards, projectLines, mainGroupBy, withGroupBy, settleScope } = lib;
    ok([sessGroupKey, sideCards, projectLines, mainGroupBy, withGroupBy, settleScope].every((f) => typeof f === "function"), "B0 2안 잣대가 잎 모듈에 있다");
    if ([sessGroupKey, sideCards, projectLines, mainGroupBy, withGroupBy, settleScope].every((f) => typeof f === "function")) {
      const lst = [R("l2", { listId: 2, lastSeen: at(0, 13) }), R("l0", { listId: 0, lastSeen: at(0, 14, 30) }), R("l3", { listId: 3, lastSeen: at(0, 14) }), R("l2b", { listId: 2, lastSeen: at(0, 9) })];
      eq(keys(groupAllSess(lst, "list", NOW, rank)), ["3", "2", "0"], "L1 리스트별 — 최근 순, «리스트 없음»(0) 은 가장 최근이어도 맨 끝");
      eq([R("a", { listId: null }), R("b", {}), R("c", { listId: 0 })].map((x) => sessGroupKey(x, "list", NOW)), ["0", "0", "0"], "L2 listId 가 null · 없음 · 0 이면 셋 다 «리스트 없음»");
      const one = R("k", { lastSeen: at(1, 10), listId: 5, projectId: 7, owner: "u2", stateKey: "busy" });
      eq(["day", "list", "project", "owner", "state", "none"].map((b) => sessGroupKey(one, b, NOW)), ["어제", "5", "7", "u2", "busy", ""], "K1 sessGroupKey 기준마다");
      const Q2 = (o = {}) => ({ proj: null, period: "all", owner: "", now: NOW, ...o });
      const pool = [R("t1", { lastSeen: at(0, 10), listId: 2, projectId: 7 }), R("t2", { lastSeen: at(0, 9), listId: 2, projectId: 8 }),
        R("y1", { lastSeen: at(1, 10), listId: 2, projectId: 7, owner: "u2" }), R("o1", { lastSeen: at(3, 10), listId: 3, projectId: 9 })];
      eq(selectAllSess(pool, Q2({ group: { by: "day", key: "오늘" } })).map((x) => x.id), ["t1", "t2"], "F1 카드(시간별 · 오늘)를 고르면 오늘 세션만");
      eq(selectAllSess(pool, Q2({ group: { by: "list", key: "2" }, proj: 7 })).map((x) => x.id), ["t1", "y1"], "F2 카드(리스트 2) + 줄(프로젝트 7)");
      ok(selectAllSess(pool, Q2({ group: null })).length === 4 && selectAllSess(pool, Q2({})).length === 4, "F3 카드를 안 골랐으면(null · 없음) 거르지 않는다");
      eq(selectAllSess(pool, Q2({ group: { by: "list", key: "2" }, owner: "u2" })).map((x) => x.id), ["y1"], "F4 카드 거르기와 사람 거르개는 AND");
      const sc1 = [R("m1", { owner: "me", projectId: 7, lastSeen: at(0, 9) }), R("m2", { owner: "me", projectId: 0, lastSeen: at(0, 8) }), R("m3", { owner: "me", projectId: 8, lastSeen: at(0, 10), stateKey: "waiting" }),
        R("u1", { owner: "u2", projectId: 7, lastSeen: at(0, 11) }), R("u2", { owner: "u2", projectId: 7, lastSeen: at(0, 7) }), R("tr", { owner: "me", projectId: 7, trashedAt: "2026-09-24T00:00:00Z" })];
      const cards = sideCards(sc1, "owner", NOW, rank);
      eq(cards.map((c) => [c.key, c.n, c.projects.map((l) => `${l.pid}:${l.n}${l.wait ? "!" : ""}`).join(",")]),
        [["me", 3, "0:1,8:1!,7:1"], ["u2", 2, "7:2"]], "C5 ★사이드바 카드(사람별) — 나 먼저(u2 가 더 최근이어도), 줄은 프로젝트 없음 맨 앞 · 최근 순 · 수 · 확인 필요 표식");
      ok(sideCards([], "day", NOW, rank).length === 0 && sideCards(null, "day", NOW, rank).length === 0, "C6 행이 없거나 null 이면 카드도 없다");
      ok(sideCards(sc1, "none", NOW, rank).length === 0, "C7 묶지 않음이면 카드가 없다");
      ok(!cards.some((c) => c.projects.some((l) => l.pid === 7 && c.key === "me" && l.n > 1)) && projectLines(sc1).find((l) => l.pid === 7).n === 3,
        "C8 휴지통 세션은 세지 않는다(카드 · 줄 모두)");
      eq([mainGroupBy({ by: "owner", group: null, proj: null }), mainGroupBy({ by: "owner", group: "me", proj: null }),
        mainGroupBy({ by: "owner", group: "me", proj: 7 }), mainGroupBy({ by: "none", group: null, proj: 7 })], ["owner", "project", "day", "none"],
        "M1 ★본문 기준 — 카드 없음은 그 기준 · 카드는 프로젝트별 · 카드+줄은 시간별 · 묶지 않음은 늘 묶지 않음");
      eq(withGroupBy({ by: "day", group: "오늘", proj: 7 }, "owner"), { by: "owner", group: null, proj: null }, "S5 다른 기준을 고르면 카드 · 줄이 풀린다");
      const same = { by: "day", group: "오늘", proj: 7 };
      ok(withGroupBy(same, "day") === same, "S6 같은 기준을 다시 고르면 그대로");
      eq(settleScope({ by: "owner", group: "gone", proj: 7 }, cards), { by: "owner", group: null, proj: null }, "S7 고른 카드가 사라지면 전체로");
      eq(settleScope({ by: "owner", group: "u2", proj: 8 }, cards), { by: "owner", group: "u2", proj: null }, "S8 고른 줄이 그 카드에 없으면 줄만 푼다");
      const keep = { by: "owner", group: "me", proj: 0 };
      ok(settleScope(keep, cards) === keep, "S9 경계 — 줄 0(프로젝트 없음)은 값이다. 카드에 있으면 그대로");
      eq(settleScope({ by: "none", group: null, proj: 99 }, [], projectLines(sc1)), { by: "none", group: null, proj: null }, "S10 묶지 않음 — 고른 프로젝트 줄이 없으면 푼다");
      //  ── 첫 화면 맞춤(원준 2026-09-25 «첫 화면은 스크롤 없이») — 카드 순서 O · 접기 P · 글 H ──
      const { planSideCards, hiddenCardsLabel } = lib;
      ok(typeof planSideCards === "function" && typeof hiddenCardsLabel === "function", "P0 접기 잣대가 잎 모듈에 있다");
      const st = [R("w", { stateKey: "waiting", lastSeen: at(2) }), R("b", { stateKey: "busy", lastSeen: at(0, 14) }), R("i", { stateKey: "idle", lastSeen: at(0, 9) })];
      eq(sideCards(st, "state", NOW, rank).map((c) => c.key), ["waiting", "busy", "idle"], "O1 ★상태별 카드는 순위 순(확인 필요가 가장 오래돼도 맨 앞) — 본문과 같다");
      eq(sideCards(days, "day", NOW, rank).map((c) => c.key), ["오늘", "어제", "이번 주", "이전"], "O2 시간별은 최근 순이 곧 오늘 → 이전");
      const lr = [R("n0", { listId: 0, lastSeen: at(0, 14) }), R("l4", { listId: 4, lastSeen: at(0, 9) }), R("l5", { listId: 5, lastSeen: at(0, 11) })];
      eq(sideCards(lr, "list", NOW, rank).map((c) => c.key), ["5", "4", "0"], "O3 ★리스트별 카드는 최근 순, 리스트 없음은 가장 최근이어도 맨 끝 — 본문과 같다");
      const mix2 = [...st, ...lr, R("u9", { owner: "u9", lastSeen: at(0, 15) }), R("y", { lastSeen: at(1, 10) }), R("o", { lastSeen: at(20), listId: 4 })];
      ok(["day", "list", "owner", "state"].every((b) => sideCards(mix2, b, NOW, rank).map((c) => c.key).join() === groupAllSess(mix2, b, NOW, rank).map((g) => g.key).join()),
        "O4 ★네 기준 모두 사이드바 카드 순서 = 본문 묶음 순서(groupAllSess)");
      if (typeof planSideCards === "function") {
        const K = ["a", "b", "c", "d", "e"];
        eq(planSideCards(K, 3, null, false), { shown: ["a", "b", "c"], hidden: 2 }, "P1 들어가는 만큼(3장)만, 나머지 2장은 접는다");
        eq(planSideCards(K, 3, "e", false), { shown: ["a", "b", "e"], hidden: 2 }, "P2 ★고른 카드가 접힐 자리면 마지막 자리를 내준다(순서 유지)");
        eq(planSideCards(K, 3, "b", false), { shown: ["a", "b", "c"], hidden: 2 }, "P3 고른 카드가 이미 보이면 그대로");
        eq(planSideCards(K, 3, null, true), { shown: K, hidden: 0 }, "P4 펼쳤으면 전부");
        eq(planSideCards(K, 5, null, false), { shown: K, hidden: 0 }, "P5 경계 — 다 들어가면(fit = 장수) 접는 줄이 없다");
        eq(planSideCards(K, 9, null, false), { shown: K, hidden: 0 }, "P5b fit 이 장수보다 커도 전부");
        eq([planSideCards([], 3, null, false), planSideCards(null, 3, null, false)], [{ shown: [], hidden: 0 }, { shown: [], hidden: 0 }], "P6 카드가 없으면 빈 계획");
        eq([planSideCards(K, 0, null, false), planSideCards(K, 0, "d", false)], [{ shown: ["a"], hidden: 4 }, { shown: ["d"], hidden: 4 }], "P7 경계 — fit 0 이어도 한 장(고른 카드가 있으면 그 카드)");
        eq(planSideCards(K, 1, "zzz", false), { shown: ["a"], hidden: 4 }, "P8 고른 카드 key 가 목록에 없으면 무시");
        eq([hiddenCardsLabel("list", 9), hiddenCardsLabel("owner", 2), hiddenCardsLabel("state", 3), hiddenCardsLabel("day", 1)],
          ["리스트 9개 더", "사람 2명 더", "상태 3개 더", "날짜 1개 더"], "H1 접는 줄 글 — 사람은 «명», 그 밖은 «개»");
      }
    }
  }
}
{
  //  U — 이름 없는 세션 판정은 sessText 한 자리다(목록이 접는 줄 · 카드 · 피크가 같은 값을 쓴다).
  //   #3870 — 그 규칙은 lib/sess-name.ts sessNameFace 로 옮겼다(세션 머리줄도 같은 것을 부른다). sessText 는 그것을 그대로 돌려준다.
  ok(/export function sessText\([^)]*\)[^{]*\{\s*return sessNameFace\(/.test(SIDE), "U0 sessText 는 lib/sess-name 의 sessNameFace 를 그대로 돌려준다");
  const st = code(cut(read("web/lib/sess-name.ts"), "export function sessNameFace(", "\n}"));
  ok(/return \{ main: last \|\| String\(s\.harness \|\| ''\) \|\| '이름 없는 세션', sub: '', named: !!last, untitled: !last \};/.test(st),
    "U1 이름 · 작업 제목 · 대화 제목이 다 없어 하네스 이름 · «이름 없는 세션»으로 떨어지면 untitled");
  ok(/if \(name && job\) return \{[^}]*untitled: false \};/.test(st) && /if \(name \|\| job\) return \{[^}]*untitled: false \};/.test(st),
    "U2 이름이나 작업 · 대화 제목이 있으면 untitled 가 아니다");
}
{
  //  W1 — 배선: 목록 · 피크 · 셸.
  const all2 = code(cut(SCREEN, "export function renderSessAll(") + "\n" + TABLE);
  ok(/const sc = sessScope\(\);/.test(all2) && /const mby = mainGroupBy\(sc\);/.test(all2) && /sessTable\(\{\s*vis, by: mby,/.test(all2) && /groupAllSess\(vis, by, o\.now, stateRank\)/.test(all2)
    && /group: sc\.group !== null \? \{ by: sc\.by, key: sc\.group \} : null/.test(all2),
    "W1a ★본문은 사이드바가 고른 기준 · 카드로 거르고 묶는다(mainGroupBy)");
  ok(/chip\('waiting', '확인 필요'/.test(all2) && /chip\('busy', '작업 중'/.test(all2) && /state: ui\.state/.test(all2), "W1b 상태 칩이 상태 거르개를 건다");
  //  ★ #4233 3판(원준 2026-09-27) — 「지금 볼 것」 카드 줄은 걷었다(이 탭의 취지는 실행 상태가 아니라 «기존 세션을 찾고 그리로 가는 것»).
  ok(!/pickNowCards/.test(SCREEN) && !/'지금 볼 것'/.test(SCREEN) && !/v2-sess-card/.test(SCREEN), "W1c ★「지금 볼 것」 카드 줄은 없다");
  ok(/const unnamed = rows\.filter\(\(it\) => it\.untitled\)/.test(all2) && /이름 없는 세션 \$\{unnamed\.length\}개/.test(all2), "W1d 이름 없는 세션은 묶음마다 한 줄로 접힌다");
  //  ★ #4233(원준 2026-09-26 «사이드 피크 개념 그냥 없애자») — 한 번 누르면 곧바로 그 세션을 홈에서 연다.
  ok(/row\.addEventListener\('click'[^\n]*open\(s\);/.test(all2) && !/openPeek/.test(all2) && !/addEventListener\('dblclick'/.test(all2),
    "W1e ★행을 한 번 누르면 홈에서 그 세션을 연다(hooks.onOpen) — 사이드 피크는 없다");
  ok(!/renderPeek/.test(SCREEN.slice(SCREEN.indexOf("export function renderSessAll("))) && !/peek: ''/.test(all2) && !/v2-sa-peek/.test(all2),
    "W1f ★[AI 세션] 목록에 피크 코드가 남아 있지 않다(상태 · 조립 · 보내기 전부)");
  ok(/ui\.sort = nextSessSort\(ui\.sort, key\)/.test(all2) && /const ordered = \(rs: readonly T\[\]\): T\[\] => sortAllSess\(rs, ui\.sort, sortFields\)/.test(all2)
    && /const rows = ordered\(g\.rows\);/.test(all2) && !/sortAllSess\(vis/.test(all2),
    "W1g ★열 머리 정렬은 묶음 안에서만 — 묶는 기준(시간별 · 리스트별 …)을 건드리지 않는다");
  const paint2 = code(cut(MAIN, "function paintSessAll(", "\nfunction repaintSessAll"));
  ok(/onNew: \(\) => \{ tabsApi\?\.add\('#\/'\); \}/.test(paint2) && /onNewTask: \(\) => \{ tabsApi\?\.add\('#\/'\); \}/.test(MAIN),
    "W1h [＋ 새 세션]은 사이드바 ＋ 와 같은 동작(홈 새 탭)");
  //  W2 — #4233(원준 2026-09-26) 열 구성과 머리줄. 열 이름은 표 맨 위 한 줄뿐이고 붙어 있다(클릭업 리스트 뷰).
  ok(/class: 'v2-sa-head'/.test(all2) && /if \(vis\.length\) list\.append\(tableHead\(\)\);/.test(all2)
    && /class: 'v2-sa-gh plain'/.test(all2) && !/\.\.\.headCols\(\)/.test(all2),
    "W2a ★열 이름은 표 맨 위 한 줄뿐 — 묶음 머리줄은 이름과 개수만 든다");
  ok(/hc\('made', '생성 시각'\)/.test(all2) && /hc\('seen', '마지막 활동'\)/.test(all2) && !/text: 'AI' \}/.test(all2) && /class: 'c-made' \}, madeCell\(Number\(s\.createdAt\)/.test(all2),
    "W2b ★「AI」 열은 없고 시각은 둘로 갈린다 — 생성 시각(절대) · 마지막 활동(상대)");
  // #4865 — 세션 행 조립(mergeSessions)·isMineSess 는 views.ts 에서 v2/sess-merge.ts 로 내려갔다(views.ts 는 다시 내보낸다).
  const VIEWS = read("web/v2/sess-merge.ts");
  ok(/createdAt: msOf\(r\.created\)/.test(VIEWS) && /createdAt: r\.first_seen \? new Date\(r\.first_seen\)\.getTime\(\) : 0/.test(VIEWS)
    && /if \(firstMs && \(!owner\.createdAt \|\| firstMs < owner\.createdAt\)\) owner\.createdAt = firstMs;/.test(VIEWS),
    "W2c ★만든 때 — 박스는 created, 기록은 first_seen, 둘 다 있으면 이른 쪽(되살린 박스는 대화가 먼저다)");
  //  W3 — 묶지 않음(원준 2026-09-25 «안묶은 완전 raw 한 전체보기도 · 드롭다운으로 오른쪽에서»).
  ok(/SESS_GROUP_BYS\.filter\(\(b\) => b\.key !== 'none'\)\.map\(row\),\s*\{ label: '', sep: true \},\s*\.\.\.SESS_GROUP_BYS\.filter\(\(b\) => b\.key === 'none'\)\.map\(row\)/.test(rs)
    && /run: \(\) => pick\(withGroupBy\(sessScope\(\), b\.key\), true\)/.test(rs),
    "W3a ★묶기 드롭다운은 사이드바 머리에 있다(시간별 · 리스트별 · 사람별 · 상태별, 구분선 아래 묶지 않음)");
  ok(!/SESS_GROUP_BYS\.filter/.test(all2) && !/'data-pick': 'by'/.test(all2) && !/showCtxMenu\([^\n]*title: '묶기'/.test(all2),
    "W3c ★본문 도구줄에는 묶기 단추가 없다(2안 — 기준은 사이드바 한 곳)");
  const flat = cut(all2, "if (by === 'none' && vis.length) {", "\n  for (const g of");
  ok(flat.includes("for (const it of ordered(vis)) { if (budget-- <= 0) break; list.append(rowOf(it)); drawn++; }") && !/untitled|v2-sa-fold/.test(flat)
    && /const groups = by === 'none' \? \[\] : groupAllSess\(vis, by, o\.now, stateRank\);/.test(all2) && /for \(const g of groups\)/.test(all2),
    "W3b ★묶지 않음이면 묶음 머리 없이 전부 최근 순, 이름 없는 세션도 접지 않는다");
  ok(/el\('span', \{ class: 'crumb k', 'data-by': sc\.by, text: byLabel \}\)/.test(all2) && /crumbs\.length \? crumbs\[crumbs\.length - 1\] : '전체'/.test(all2),
    "W4a 빵부스러기는 «AI 세션 / 기준 / 고른 것», 안 골랐으면 «전체»");
  ok(/secHead\('세션 목록', total \|\| null, byBtn,/.test(rs) && /fitSessCards\(listEl, plans\.length,/.test(rs)
    && /class: 'v2-ksp v2-pcard v2-scard open'/.test(rs) && /v2-pg-past/.test(rs),
    "W4b 사이드바는 위키 사이드바 3판 부품(.v2-ksp 카드 · 「N개 더」 · 줄 나누기 fitWikiList), 드롭다운은 머리의 ＋ 앞");
  ok(/fitSessCards\(listEl, plans\.length, \(fit\) => \{/.test(rs) && /const planFor = \(fit: number\) => planSideCards\(plans\.map\(\(x\) => x\.key\), fit, sc\.by === 'none' \? null : sc\.group,/.test(rs)
    && /foldRow\(hidden\)/.test(rs) && /hiddenCardsLabel\(sc\.by, hidden\)/.test(rs) && /sessCardsOpen\.has\(sc\.by\)/.test(rs),
    "W5a ★카드는 들어가는 만큼(fitSessCards · planSideCards), 나머지는 «리스트 N개 더» 한 줄 · 누르면 펼침/접기");
  ok(/run: \(\) => pick\(withGroupBy\(sessScope\(\), b\.key\), true\) \}\);/.test(rs) && /hooks\.onSessProject\?\.\(\{ keepDrawer \}\)/.test(rs)
    && /if \(!opts\?\.keepDrawer\) mobile\?\.closeAll\(\);/.test(MAIN),
    "W5c 폰: 묶기 기준을 바꾸면 서랍을 열어 둔다(카드 · 줄을 고를 때만 닫는다)");
  const fitFn = cut(SIDE, "function fitSessCards(", "\n}\n");
  ok(/if \(listNaturalHeight\(listEl\) <= H\) break;/.test(fitFn) && /budget: 0/.test(fitFn) && /fitWikiList\(listEl, p\.order, p\.sizes, p\.forced, p\.build\)/.test(fitFn),
    "W5b 장수는 최소 줄 수로 그려 넘치지 않는 가장 큰 값, 그 뒤 줄 나누기는 위키와 같은 fitWikiList");
  const ICONS_SRC = read("web/lib/icon-paths.ts");   // #4233: 그림 표는 lib/icon-paths.ts 한 벌
  const usedIc = [...(rs.match(/sc\.by === 'day' \? '([a-z]+)' : sc\.by === 'owner' \? '([a-z]+)' : '([a-z]+)'/) || []).slice(1)];
  ok(usedIc.length === 3 && usedIc.every((n) => new RegExp("\\n  " + n + ": '").test(ICONS_SRC)),
    "W4c 카드 머리 아이콘(시간 · 사람 · 그 밖)이 전부 ICONS 에 있다 — 없는 이름은 격자 아이콘으로 조용히 떨어진다(리뷰 지적)");
  const CSS = read("public/styles/47-v2-rail.css");
  ok(/\.v2-sa-peek \{[^}]*position: absolute;[^}]*width: min\(640px, 100%\)/.test(CSS) && /\.v2-sa-row \{ height: 46px;/.test(CSS),
    "W1i 덧창 640px(위키 2판) · 행 46px");
}
console.log(`\n#4158 [AI 세션] 프로젝트 리스트 · 전체 목록: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
