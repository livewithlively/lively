// 「애자일」 앱(#5975) — 화면이 보여 주는 묶음 · 날짜 · 줄 다듬기 · 같은 일 알아보기 · 붙여 넣은 글 읽기 · 슬랙 글(apps/builtin/agile/shared/model.ts)을 값으로, 셸 배선을 소스로 잰다.
//  화면은 두 파일이다 — apps/builtin/agile/ui/app.ts(들머리 · 계획) · apps/builtin/agile/ui/scrum-retro.ts(틀 · 스크럼 · 회고, 원준의 «스크럼 · 회고» 앱에서 옮김 #5918).
//  실행: npm run build:web && node scripts/agile-app.test.mjs
//
//  V: 사양 엣지 표 한 행 = 단언 하나 이상(행 이름이 단언 이름 앞에 붙는다).
//  W: 배선 — 시험이 그 모듈을 실제로 불렀나 · 화면이 이 셈을 모듈에서 가져다 쓰나(화면에 사본이 없나).
//  S: 셸 배선 — 앱 표 · 빌트인 패키지 · 렌더러 목록 · 셸 대장 · 라우터 · 사이드바 · 스위치 · CSS 링크 · 화면이 부르는 주소가 서버 정의에 있나.
//  ⚠ 단언을 하나씩 끝까지 센다(첫 실패에서 멈추지 않는다). 변이(셈을 일부러 망가뜨린 판)로 빨간불을 먼저 봤다 —
//   월요일 셈 · 월요일의 직전 영업일 · 사람별 차례 · 맨 앞 세부 항목 · 넘길 후보의 끝낸 줄 · 세부 항목을 센 비율 · 렌더러 목록에서 뺀 판.
//   #6639(우선순위 알약 · 백로그): 보통 알약 시험(Q0 · Q4)은 고치기 전 코드에서 빨간불을 먼저 봤고, 새 셈은 변이 13개로 봤다 —
//   보통 알약을 뺀 판 · 높음 색조 · 묶음 안 차례 · 모르는 우선순위 · 함께 하는 쪽 거르기 · 낱말 하나만 맞는 글 찾기 · 높음을 안 센 수 ·
//   닫힌 주기를 넣을 주기로 · 오늘을 품은 주기를 안 보는 판 · 거리가 같을 때 지난 주기 · 번호를 안 보는 차례 견주기 · 우선순위를 안 바꾸는 놓기 · 뒤를 안 미는 놓기.
//   #6639 고친 안(2026-12-21 · 쌓은 사람별 칸): 새 시험(ST · LN · AG · SK · BC · BM · BL13~)은 고치기 전 코드(1안)에서 빨간불을 먼저 봤고, 새 셈은 변이로 봤다 —
//   내 칸을 맨 앞에 안 세우는 판 · 에이전트를 사람과 섞는 판 · 이름순을 안 보는 판 · 내 빈 칸을 빼는 판 · 칸 안 차례를 안 세우는 판 · 260px 경계를 넘긴 판 ·
//   좁은 화면에서도 줄로 바꾸는 판 · 14일째를 «넘음» 으로 세는 판 · 2주 넘은 일을 안 세는 판 · 다른 칸에 놓기를 받는 판 · 사람을 안 가리는 기억 열쇠.
//   #6639 항목 모달(2026-12-21 · 고치고 저장): 새 시험(DR · NB · PI · RM · CV · SP · PO · RB · SC · HM · MD)은 고치기 전 코드(서랍)에서 빨간불을 먼저 봤고, 새 셈은 변이로 봤다 —
//   안 고친 칸까지 보내는 판 · 비운 칸을 clear 에 안 싣는 판 · 글의 앞뒤 빈칸을 고침으로 세는 판 · 함께 하는 사람의 차례를 고침으로 세는 판 · 맡은 사람을 함께에서 안 빼는 판 ·
//   목적을 비울 때 지표까지 clear 에 싣는 판 · 고친 게 있어도 묻지 않고 닫는 판 · 보내는 중에 닫는 판 · 앞뒤 항목을 한 칸 건너뛰는 판 · 목록에 없는 항목에 앞뒤를 주는 판 ·
//   지우기가 주기를 안 비우는 판 · 넘긴 항목을 되돌리는 판 · 제안을 계획으로 넣는 판 · 내가 고친 칸을 서버 값으로 덮는 판 · 닫힌 주기에서 다시 여는 판 · 보드 차례를 표 차례로 세는 판.
//   #6639 화면을 보고 고친 것(2026-12-21 · 제목 칸 · 확인 창 · 단추 이름): 새 시험(AS · TT · CF · FT)과 고친 시험(DR22 · BL22 · MD8 · MD11 · MD13 · MD16 · MD17 · MD19)은 고치기 전 코드(띠로 묻던 판)에서 빨간불을 먼저 봤다.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
//  주석은 빼고 본다. 머리말에 적힌 낱말이 단언을 통과시키면 그 시험은 아무것도 안 잡는다.
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: 200 })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);

// ───────────────────────── W. 배선 ─────────────────────────
let M = null, loadErr = "";
//  소스를 묶어 부른다(AGILE_MODEL_JS 는 변이 시험이 망가뜨린 사본을 가리킬 때만 준다).
try { M = process.env.AGILE_MODEL_JS ? await import(pathToFileURL(process.env.AGILE_MODEL_JS).href) : await loadAppModule("apps/builtin/agile/shared/model.ts"); } catch (e) { loadErr = String(e && e.message); }
ok(!!M, "W0 셈이 화면 없는 모듈(shared/model.ts)에 있고 혼자 불린다", loadErr);
const SRC = read("apps/builtin/agile/shared/model.ts"), UI = code(read("apps/builtin/agile/ui/app.ts") + "\n" + read("apps/builtin/agile/ui/scrum-retro.ts"));
if (M) {
  const exported = [...SRC.matchAll(/^export (?:async )?(?:function|const) ([A-Za-z_0-9]+)/gm)].map((m) => m[1]);
  ok(exported.length >= 20 && exported.every((n) => n in M), "W0 소스가 내보내는 이름을 전부 불렀다", exported.filter((n) => !(n in M)));
  const used = ["boardGroups", "peopleGroups", "goalGroups", "progressText", "cycleProgress", "prevBusinessDay", "weekDays", "mondayOf", "addDays", "statusTone", "sessionPromptFor", "slackScrumRows",
    "itemOfLine", "linesOfItems", "simText", "bizBetween", "parseLines", "scrumParts", "scrumSlackText", "scrumSlackHtml", "retroSlackText", "retroSlackHtml", "KPT_SECS", "SIM", "C_SIM", "reopenPlan", "nextCycleOf",
    "priorityPill", "backlogFilter", "backlogCounts", "backlogMove", "openCycles", "pickTargetCycle",
    "backlogStackers", "stackerOf", "backlogUseLanes", "backlogAge", "stackedDay", "backlogSumKey", "mmdd",
    "itemDraftOf", "blankDraft", "draftChanges", "draftProblem", "draftBody", "newItemBody", "putInBody", "removeItemBody", "restoreItemBody", "closeVerdict", "stepItems", "planOrder", "itemStale", "rebaseDraft",
    "statusChoices", "itemHasMore", "ownerToken", "DRAFT_LABEL", "askSpec", "askDest"];
  const imp = [...UI.matchAll(/import \{([\s\S]*?)\} from '\.\.\/shared\/model\.js'/g)].map((m) => m[1]).join(",");
  ok(used.every((n) => new RegExp(`\\b${n}\\b`).test(imp)), "W0 화면이 셈을 모듈에서 가져온다", used.filter((n) => !new RegExp(`\\b${n}\\b`).test(imp)));
  const copies = [...used, "coreText", "cleanSlack", "itemGroups", "listText", "listHtml", "escHtml", "cleanLines", "ownerArg"];
  ok(!copies.some((n) => new RegExp(`(?:function|const|let|var) ${n}\\b`).test(UI)), "W0 화면에 같은 이름의 사본이 없다(옮겨 온 앱의 셈도 모듈로 갔다)", copies.filter((n) => new RegExp(`(?:function|const|let|var) ${n}\\b`).test(UI)));
}

if (M) {
  // ───────────────────────── V. 셈과 말 ─────────────────────────
  const item = (id, status, extra = {}) => ({ id, cycle_id: 1, statement: `일 ${id}`, track: "sprint", status, sort: id, owner: null, goal: null, projects: [], progress: { linked: 0, done: 0 }, scrum: { lines: 0, done: 0 }, ...extra });
  const A = { kind: "member", id: "m-a", name: "가람" }, B = { kind: "member", id: "m-b", name: "나래" }, R = { kind: "agent", id: "agent:raon", key: "raon", name: "라온", member_id: "agent-raon" };

  // B — 보드
  const bg = M.boardGroups([item(1, "planned"), item(2, "active"), item(3, "done"), item(4, "dropped"), item(5, "carried_over"), item(6, "planned"), item(7, "proposed")]);
  eq(bg.map((g) => [g.key, g.items.map((x) => x.id)]), [["proposed", [7]], ["planned", [1, 6]], ["active", [2]], ["done", [3]], ["closed", [4, 5]]], "B1 상태 칸 다섯이 정해진 차례로 서고 버림 · 넘김은 한 칸에 모인다");
  eq(M.boardGroups([]).map((g) => [g.key, g.items.length]), [["proposed", 0], ["planned", 0], ["active", 0], ["done", 0], ["closed", 0]], "B2 항목이 없어도 칸 다섯이 빈 채로 선다");
  eq(bg.map((g) => g.drop), [null, "planned", "active", "done", null], "B3 놓아서 옮길 수 있는 칸은 계획 · 진행 · 끝냄 셋");

  // P — 사람별
  const pg = M.peopleGroups([item(1, "planned", { owner: B }), item(2, "planned", { owner: A }), item(3, "active"), item(4, "done", { owner: B }), item(5, "active", { owner: R }), item(6, "planned"), item(7, "planned")]);
  eq(pg.map((g) => [g.label, g.items.map((x) => x.id)]), [["나래", [1, 4]], ["가람", [2]], ["라온", [5]], ["맡은 쪽 없음", [3, 6, 7]]], "P1 많은 쪽부터 · 같으면 이름순 · 맡은 쪽 없는 묶음은 가장 많아도 맨 뒤");
  eq(pg.map((g) => g.owner?.kind ?? null), ["member", "member", "agent", null], "P2 묶음이 맡은 쪽을 그대로 지닌다(사람 · 에이전트 · 없음)");
  eq(M.peopleGroups([]), [], "P3 항목이 없으면 묶음도 없다");
  //  #6081 함께 하는 쪽 — 맡은 쪽의 묶음과 함께 하는 쪽의 묶음에 둘 다 들고, 한 묶음에 두 번 들지 않는다
  const pw = M.peopleGroups([item(1, "planned", { owner: A, with: [B] }), item(2, "planned", { owner: B }), item(3, "active", { owner: A, with: [A, B, B] }), item(4, "planned", { with: [R] })]);
  eq(pw.map((g) => [g.label, g.items.map((x) => x.id)]), [["나래", [1, 2, 3]], ["가람", [1, 3]], ["라온", [4]], ["맡은 쪽 없음", [4]]], "P4 함께 하는 쪽의 묶음에도 그 항목이 들고 · 한 묶음에 한 번만 · 맡은 쪽 없는 항목은 그 묶음에도 남는다");

  // G — 목적별
  const gg = M.goalGroups([item(1, "planned"), item(2, "planned", { goal: { id: 9, statement: "전환을 늘린다" } }), item(3, "planned", { goal: { id: 4, hidden: true } }), item(4, "done", { goal: { id: 2, statement: "지식을 지킨다" } }),
    item(5, "active", { goal: { id: 9, statement: "전환을 늘린다" } }), item(6, "planned", { goal: { id: 7, hidden: true } }), item(7, "planned", { goal: { id: 10, statement: "열 번째" } })]);
  eq(gg.map((g) => [g.label, g.goalId, g.items.map((x) => x.id)]), [["지식을 지킨다", 2, [4]], ["전환을 늘린다", 9, [2, 5]], ["열 번째", 10, [7]], ["볼 수 없는 목적", null, [3, 6]], ["목적에 이어지지 않은 일", null, [1]]],
    "G1 목적 번호순(9 다음 10 — 글자순이 아니다) · 볼 수 없는 목적은 이름 없이 한 묶음 · 목적 없는 일은 맨 뒤");
  eq(M.goalGroups([]), [], "G2 항목이 없으면 묶음도 없다");

  // T — 한 줄 글
  eq([M.progressText({ progress: { linked: 0, done: 0 } }), M.progressText({ progress: { linked: 3, done: 0 } }), M.progressText({ progress: { linked: 3, done: 3 } })], ["실행 없음", "실행 3개", "실행 3개 · 3개 끝"], "T1 붙은 실행 한 줄 — 없음 · 수만 · 전부 끝남(경계)");
  ok(!/NaN|Infinity|0%/.test(M.cycleProgress(0, 0)) && /6/.test(M.cycleProgress(6, 2)) && /2/.test(M.cycleProgress(6, 2)), "T2 주기 요약 — 항목이 없으면 0 으로 나눈 말을 하지 않는다 · 있으면 전체와 끝낸 수를 말한다", [M.cycleProgress(0, 0), M.cycleProgress(6, 2)]);

  // D — 날짜
  eq([M.mondayOf("2026-12-07"), M.mondayOf("2026-12-09"), M.mondayOf("2026-12-13"), M.mondayOf("2027-01-01")], ["2026-12-07", "2026-12-07", "2026-12-07", "2026-12-28"], "D1 그 주의 월요일 — 월요일 자신(경계) · 주중 · 일요일(경계 — 엿새 앞) · 해를 넘는 주");
  eq([M.prevBusinessDay("2026-12-08"), M.prevBusinessDay("2026-12-11"), M.prevBusinessDay("2026-12-07"), M.prevBusinessDay("2026-12-06"), M.prevBusinessDay("2026-12-05")], ["2026-12-07", "2026-12-10", "2026-12-04", "2026-12-04", "2026-12-04"],
    "D2 직전 영업일 — 화 · 금은 하루 전 · 월요일(경계) · 일요일 · 토요일은 지난 금요일");
  eq(M.weekDays("2026-12-07", new Set()), ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"], "D3 한 주는 월~금 다섯");
  eq(M.weekDays("2026-12-07", new Set(["2026-12-13", "2026-12-12", "2026-12-08"])).slice(5), ["2026-12-12", "2026-12-13"], "D3 토 · 일에 쓴 것이 있으면 그 날을 차례대로 더한다");
  eq(M.weekDays("2026-12-07", new Set(["2026-12-06", "2026-12-14", "2026-12-20"])).length, 5, "D3 다른 주의 날만 쓴 집합이면 월~금 그대로다");
  eq([M.dayLabel("2026-12-07"), M.dayLabel("2026-12-13"), M.shortDay("2026-01-05"), M.shortDay(null), M.periodLabel({ period: ["2026-12-07", "2026-12-13"] })], ["12/7 (월)", "12/13 (일)", "1/5", "", "12/7 ~ 12/13"], "D4 날짜의 말 — 요일 · 앞의 0 을 뗀다 · 빈 값은 빈 글");
  eq([M.addDays("2026-12-31", 1), M.addDays("2027-03-01", -1)], ["2027-01-01", "2027-02-28"], "D5 날을 더하고 빼면 해와 달을 넘는다");

  // L — 줄
  eq(M.cleanLines([{ body: "  " }, { body: " 가 ", depth: 1 }, { body: "나", depth: 1, done: true }, { body: "" }, { body: "다" }]),
    [{ body: "가", depth: 0 }, { body: "나", depth: 1, done: true }, { body: "다", depth: 0 }], "L1 빈 줄을 빼고 앞뒤 빈칸을 다듬는다 · 빈 줄이 빠져 맨 앞이 된 세부 항목은 윗줄이 된다");
  eq([M.cleanLines([]), M.cleanLines([{ body: "   " }])], [[], []], "L1 줄이 없거나 빈 줄뿐이면 0개");
  const prev = [{ id: 1, body: "가", done: true }, { id: 2, body: "나" }, { id: 3, body: "나의 세부", depth: 1 }, { id: 4, body: "다" }, { id: 5, body: "라", first_day: "2026-12-01", plan_item_id: 7 }];
  eq(M.carryCandidates(prev, [{ body: "다 " }]).map((l) => l.id), [2, 5], "L2 넘길 후보 — 끝낸 줄 · 세부 항목 · 오늘 할 일에 이미 있는 글(뒤 빈칸만 다름)은 뺀다");
  eq([M.carryCandidates([], [{ body: "가" }]), M.carryCandidates(prev, prev).length], [[], 0], "L2 직전 영업일 줄이 없으면 후보도 없다 · 전부 이미 있으면 0개");
  eq(M.carried(prev[1], "2026-12-04"), { body: "나", depth: 0, done: false, first_day: "2026-12-04", plan_item_id: null }, "L3 넘긴 줄 — 번호를 떼고 처음 계획한 날을 그 줄을 쓴 날로 단다");
  eq(M.carried(prev[4], "2026-12-04"), { body: "라", depth: 0, done: false, first_day: "2026-12-01", plan_item_id: 7 }, "L3 이미 넘겨 온 줄은 처음 날을 잇고 계획 항목도 따라간다");
  eq([M.doneRatio([]), M.doneRatio([{ body: "세부만", depth: 1, done: true }]), M.doneRatio([{ body: "가", done: true }, { body: "세부", depth: 1 }, { body: "나" }]), M.doneRatio([{ body: "가", done: true }, { body: "나", done: true }, { body: "세부", depth: 1 }])],
    [null, null, 0.5, 1], "L4 끝낸 비율 — 줄이 없거나 세부 항목뿐이면 «없음»(0 이 아니다) · 세부 항목은 세지 않는다 · 윗줄을 전부 끝내면 1(경계)");

  // X — 계획 항목에서 연 세션의 첫 지시 · 옮겨 온 기록의 원문
  const full = M.sessionPromptFor({ id: 42, statement: " 셀프서브 온보딩 흐름을 만든다 ", detail_md: "웹에서 시작해 앱에서 잇는다", due_on: "2026-12-11" });
  ok(/#42\b/.test(full) && full.includes("«셀프서브 온보딩 흐름을 만든다»") && full.includes("웹에서 시작해 앱에서 잇는다") && full.includes("2026-12-11") && full.includes("plan_item_get {id:42}"),
    "X1 첫 지시 — 항목 번호 · 다듬은 결과 한 줄 · 자세한 내용 · 기한 · 항목을 읽는 길", full);
  const bare = [M.sessionPromptFor({ id: 7, statement: "가" }), M.sessionPromptFor({ id: 7, statement: "가", detail_md: "   ", due_on: null })];
  ok(bare.every((t) => !/자세한 내용|기한/.test(t) && t.includes("plan_item_get {id:7}")), "X2 자세한 내용 · 기한이 없거나 빈 글이면 그 줄을 넣지 않는다", bare);
  // G — 슬랙에서 가져오기(사양 2026-12-09 원준 «빈거만 채우고 있는걸 수정하진 못하게» · 엣지 표 E1~E16)
  const msg = (member, day, ts, text) => ({ ts: String(ts), day, written_at: new Date(ts * 1000).toISOString(), member, text, slack_user: member ? "U" + member : "Ux" });
  const none = () => null;
  const run = (msgs, from = "2026-12-07", to = "2026-12-11", existing = none) => M.slackScrumRows(msgs, existing, from, to, (p) => "슬랙 #애자일 · 글 " + p.ts);
  const sm = (d, ts, prev, today) => msg("sm", d, ts, (prev ? "직전 영업일 한 일\n" + prev.map((x) => " " + x).join("\n") + "\n\n" : "") + "오늘 할 일\n" + today.map((x) => " " + x).join("\n"));
  const g1 = run([sm("2026-12-07", 100, null, ["가 하기", "나 하기"])]);
  eq(g1.rows.map((r) => [r.owner.member, r.day, r.plan.map((l) => l.body), r.ref, r.written_at]), [["sm", "2026-12-07", ["가 하기", "나 하기"], "슬랙 #애자일 · 글 100", new Date(100000).toISOString()]],
    "G1(E1) «오늘 할 일» 아래 줄이 그날 그 사람의 할 일이 된다 — 원문 표시 · 처음 쓴 시각을 단다");
  eq(run([msg("sm", "2026-12-07", 1, "금일 회고는 2시에 진행하시죠!!"), msg("sm", "2026-12-08", 2, "직전 영업일 한 일\n• 가\n")]).rows, [], "G2(E2) «오늘 할 일» 이 없는 글(공지 · 직전 영업일만 쓴 글)은 스크럼이 아니다");
  eq(run([msg("sm", "2026-12-07", 1, "오늘 할 일\n• A &amp; B &lt;초안&gt;\n• <@U0BL3909LTH|원준> 과 <https://x.example/a|덱> 보기\n• *굵게* 쓴 일")]).rows[0].plan.map((l) => l.body),
    ["A & B <초안>", "@원준 과 덱 보기", "굵게 쓴 일"], "G3(E3) 슬랙 표기(&amp; · 사람 · 주소 · 굵게)를 글로 푼다");
  eq(run([msg("sm", "2026-12-07", 1, "*오늘 할 일*\n  가\n  나\n      ◦ 나의 세부\n  다")]).rows[0].plan.map((l) => [l.body, l.depth]), [["가", 0], ["나", 0], ["나의 세부", 1], ["다", 0]],
    "G4(E4) 줄마다 앞에 빈칸을 둔 글은 그 빈칸을 0 으로 잰다(통째로 세부 항목이 되지 않는다) · ◦ 는 세부 항목");
  const g5 = run([sm("2026-12-07", 1, null, ["제품 고도화", "govtech 시상", "기술 스터디 (w/ 원준)"]), sm("2026-12-08", 2, ["govtech 시상", "어니스트 미팅 준비"], ["어니스트 미팅"])]);
  eq(g5.rows[0].plan.map((l) => [l.body, !!l.done]), [["제품 고도화", false], ["govtech 시상", true], ["기술 스터디 (w/ 원준)", false]], "G5(E5) 다음 영업일 글의 «직전 영업일 한 일» 과 같은 할 일은 끝냄");
  eq(g5.rows[0].extra.map((l) => l.body), ["어니스트 미팅 준비"], "G5(E5) 할 일과 맞지 않은 줄은 계획 밖에 한 일");
  const g6 = run([sm("2026-12-07", 1, null, ["가 하기"]), sm("2026-12-09", 3, ["가 하기", "딴 일"], ["나 하기"])]);
  eq([g6.rows[0].plan.map((l) => !!l.done), g6.rows[0].extra], [[false], []], "G6(E6) 다음 글이 바로 다음 영업일이 아니면(화요일을 건너뜀) 끝냄도 계획 밖도 모른다");
  const g7 = run([sm("2026-12-04", 1, null, ["금요일 일"]), sm("2026-12-07", 2, ["금요일 일"], ["월요일 일"])], "2026-12-04", "2026-12-07");
  eq(g7.rows.map((r) => [r.day, r.plan.map((l) => !!l.done)]), [["2026-12-04", [true]], ["2026-12-07", [false]]], "G7(E7) 월요일 글의 직전 영업일은 금요일이다");
  const g8 = run([sm("2026-12-07", 1, null, ["고위드 개발 마무리", "회고"]), sm("2026-12-08", 2, ["회고"], ["고위드 개발 마무리", "새 일"])]);
  eq(g8.rows[1].plan.map((l) => l.first_day ?? null), ["2026-12-07", null], "G8(E8) 직전 영업일(이번에 채운 날)에 안 끝낸 일과 같은 윗줄은 그 날부터 넘겨 온 일");
  const g8b = run([sm("2026-12-08", 2, null, ["고위드 개발 마무리"])], "2026-12-07", "2026-12-11",
    (m, d) => (d === "2026-12-07" ? [{ t: "고위드 개발 마무리", l: 0, d: false, c: "2026-12-02" }, { t: "끝낸 일", l: 0, d: true, c: null }] : null));
  eq(g8b.rows[0].plan.map((l) => l.first_day ?? null), ["2026-12-02"], "G9(E9) 직전 영업일이 이미 앱에 있으면 그 줄의 처음 계획한 날을 잇는다");
  const g10 = run([sm("2026-12-07", 1, null, ["가"]), sm("2026-12-08", 2, null, ["나"])], "2026-12-07", "2026-12-11", (m, d) => (d === "2026-12-07" ? [{ t: "앱에 쓴 것", l: 0, d: false, c: null }] : null));
  eq([g10.rows.map((r) => r.day), g10.skipped], [["2026-12-08"], [{ member: "sm", day: "2026-12-07" }]], "G10(E10) 이미 적힌 날은 채우지 않고 센다(있는걸 수정하지 않는다)");
  const g11 = run([msg(null, "2026-12-07", 1, "오늘 할 일\n• 남의 일"), msg(null, "2026-12-07", 2, "공지"), sm("2026-12-07", 3, null, ["가"])]);
  eq([g11.rows.map((r) => r.owner.member), g11.unknown], [["sm"], 1], "G11(E11) 구성원과 이어지지 않은 사람의 스크럼은 채우지 않고 사람 수만 센다(공지는 세지 않는다)");
  eq(run([sm("2026-12-07", 5, null, ["고친 글"]), sm("2026-12-07", 1, null, ["처음 글"])]).rows.map((r) => r.plan.map((l) => l.body)), [["고친 글"]], "G12(E12) 같은 날 글이 둘이면 나중 글");
  const g13 = run([sm("2026-12-11", 1, null, ["금요일 일"]), sm("2026-12-14", 2, ["금요일 일"], ["다음 주 일"])]);
  eq(g13.rows.map((r) => [r.day, r.plan.map((l) => !!l.done)]), [["2026-12-11", [true]]], "G13(E13) 범위 밖 날(다음 주 월요일)은 채우지 않고 끝냄을 맞추는 데만 쓴다");
  eq(run([sm("2026-12-07", 1, null, ["첫날"]), sm("2026-12-11", 2, null, ["끝날"]), sm("2026-12-06", 0, null, ["앞"]), sm("2026-12-12", 3, null, ["뒤"])]).rows.map((r) => r.day), ["2026-12-07", "2026-12-11"], "G14(E14) 경계 — from · to 날은 채우고 그 밖은 뺀다");
  eq(run([sm("2026-12-07", 1, null, ["가"])], "2026-12-07", "2026-12-11", () => []).rows, [], "G15(E15) 빈 스크럼([])도 «있는 날» 이다 — null 일 때만 채운다");
  const g16 = run([sm("2026-12-07", 1, null, ["주간 회의록 정리", "주간 회의록 정리하기"]), sm("2026-12-08", 2, ["주간 회의록 정리하기"], ["나"])]);
  eq(g16.rows[0].plan.map((l) => !!l.done), [false, true], "G16(E16) 직전 영업일 한 일 한 줄은 가장 닮은 할 일 하나만 끝냄으로 한다");

  // I — 기록의 줄 ↔ 화면의 항목(옮겨 온 앱은 항목 {t, l, d, c} 로 다룬다)
  const line = { id: 5, body: "가", depth: 1, done: true, first_day: "2026-12-01", plan_item_id: 7, carried_from_id: 3 };
  eq(M.itemOfLine(line), { t: "가", l: 1, d: true, c: "2026-12-01", id: 5, pi: 7, cf: 3, k: "i5" }, "I1 줄 → 항목 — 번호 · 처음 계획한 날 · 계획 항목 · 이어 온 Try 를 다 싣고, 열쇠는 줄 번호에서");
  eq(M.itemOfLine({ body: "새 줄" }), { t: "새 줄", l: 0, d: false, c: null, id: null, pi: null, cf: null, k: undefined }, "I1 번호 없는 줄은 열쇠도 없다(화면이 새로 단다)");
  eq(M.linesOfItems([M.itemOfLine({ id: 1, body: "윗줄" }), M.itemOfLine(line)]), [{ id: 1, body: "윗줄", depth: 0, done: false, first_day: null, plan_item_id: null }, { id: 5, body: "가", depth: 1, done: true, first_day: "2026-12-01", plan_item_id: 7, carried_from_id: 3 }],
    "I2 항목 → 줄 — 다시 줄로 돌리면 번호가 그대로라 저장이 그 줄을 제자리에서 고친다");
  eq(M.linesOfItems([{ t: "  ", l: 0, d: false, c: null }, { t: "세부로 시작", l: 1, d: false, c: null }, { t: "다", l: 0, d: false, c: null, k: "x1" }]),
    [{ body: "세부로 시작", depth: 0, done: false, first_day: null, plan_item_id: null }, { body: "다", depth: 0, done: false, first_day: null, plan_item_id: null }], "I2 빈 항목은 빠지고 · 맨 앞 세부 항목은 윗줄이 되고 · 번호 없는 항목은 번호를 지어내지 않는다");

  // M — 같은 일 알아보기(규칙 — AI 를 쓰지 않는다)
  eq([M.SIM, M.C_SIM], [0.6, 0.3], "M0 문턱 — 비슷한 글 0.6 · 넘겨 온 날짜가 맞으면 0.3");
  eq([M.coreText("[FE] 로그인 고치기 (w/ 가람)"), M.coreText("(긴급) 배포 준비 https://x.example/a, 정리"), M.coreText("회의 (오후) (2시)")], ["로그인고치기", "배포준비정리", "회의"], "M1 알맹이 — 앞 태그 · 함께한 사람 · 끝의 덧말 · 주소 · 빈칸과 문장부호를 뺀다");
  eq([M.simText("[FE] 로그인 고치기", "로그인 고치기 (w/ 가람)"), M.simText("결제 모듈 리팩터링", "결제 모듈 리팩터링 마무리"), M.simText("", "가"), M.simText("가", "나")], [1, 0.9, 0, 0], "M2 같은 알맹이 1 · 네 글자 이상을 품으면 0.9 · 빈 글 · 다른 한 글자 0");
  ok(M.simText("주간 회의록 정리", "주간 회의록 정리하기") >= M.SIM && M.simText("주간 회의록 정리", "신규 고객 미팅") < M.C_SIM, "M3 말끝만 다르면 같은 일(SIM 이상) · 다른 일은 날짜가 맞아도 같은 일로 보지 않는다(C_SIM 아래)", [M.simText("주간 회의록 정리", "주간 회의록 정리하기"), M.simText("주간 회의록 정리", "신규 고객 미팅")]);
  eq([M.bizBetween("2026-12-04", "2026-12-07"), M.bizBetween("2026-12-07", "2026-12-07"), M.bizBetween("2026-12-07", "2026-12-14"), M.bizBetween("2026-12-05", "2026-12-06")], [1, 0, 5, 0], "M4 영업일 수 — 금→월은 1(주말을 세지 않는다) · 같은 날 0 · 한 주 5 · 주말끼리 0");

  // R — 붙여 넣은 슬랙 글 읽기
  eq(M.parseLines("직전 영업일 한 일\n• [x] 가\n    ◦ 세부\n\n오늘 할 일:\n- *나*,\n1. 다\n> ~취소~ 됨"),
    [{ t: "직전 영업일 한 일", l: 0, d: false, head: "done" }, { t: "가", l: 0, d: true, head: null }, { t: "세부", l: 1, d: false, head: null }, { t: "오늘 할 일:", l: 0, d: false, head: "plan" },
      { t: "나", l: 0, d: false, head: null }, { t: "다", l: 0, d: false, head: null }, { t: "취소 됨", l: 0, d: false, head: null }],
    "R1 제목 줄 · 글머리(• - 1.) · 끝냄 칸 [x] · 들여쓴 ◦ 세부 · 슬랙 굵게/취소 표시 · 줄 끝 쉼표 · 인용 > 를 알아본다");
  eq(M.parseLines("  \n\r\n"), [], "R1 빈 글이면 0개");
  eq(M.parseLines("• 가\n◦ 들여쓰기가 빠진 세부\n▫ 또 하나").map((x) => x.l), [0, 1, 1], "R1 붙여 넣으며 들여쓰기가 빠져도 ◦ · ▫ 글머리는 세부 항목이다");
  eq(M.parseLines("• Keep — 계속 유지할 것\n    ◦ 가\n• Problem\n• Try — 다음번에 시도할 액션").map((x) => x.head), ["keep", null, "problem", "try"], "R2 회고 틀(글머리가 붙은 Keep · Problem · Try 제목)을 알아본다");
  eq(M.cleanSlack("*굵게* 와 _기울임_ 과 a*b*c,"), "굵게 와 기울임 과 a*b*c", "R3 낱말을 감싼 표시만 걷는다(낱말 속 * 는 그대로)");

  // K — 슬랙에 붙여 넣을 글
  const it = (t, l = 0, d = false) => ({ t, l, d, c: null });
  const sp = M.scrumParts([it("가", 0, true), it("가 세부", 1, true), it("나")], [it("급한 일")], [it("다"), it("다 세부", 1)], " 막힘 없음 ");
  eq(M.scrumSlackText(sp), "직전 영업일 한 일\n• 가\n• 급한 일\n\n오늘 할 일\n• 다\n    ◦ 다 세부\n\n메모\n막힘 없음",
    "K1 스크럼 글 — 직전 영업일은 끝낸 윗줄과 계획 밖에 한 일 · 오늘 할 일은 세부까지 · 메모는 다듬어 맨 끝");
  eq(M.scrumSlackText(M.scrumParts([], [], [], "  ")), "직전 영업일 한 일\n• (없음)\n\n오늘 할 일\n• (없음)", "K1 적은 것이 없으면 (없음) · 빈 메모는 칸째 뺀다");
  const html = M.scrumSlackHtml(M.scrumParts([], [], [it("<b>&\"")], "a\nb"));
  ok(html.includes("<li>&lt;b&gt;&amp;&quot;</li>") && !html.includes("<b>&") && html.includes("a<br>b") && html.startsWith('<meta charset="utf-8">'), "K2 서식 글은 글을 이스케이프하고 메모 줄바꿈을 <br> 로", html);
  const sectionGap = /<\/ul>([\s\S]*?)<div><b>오늘 할 일<\/b>/.exec(html)?.[1] ?? '';
  eq(sectionGap.replace(/<[^>]+>/g, '').replaceAll('&nbsp;', '\u00a0'), '\u00a0', 'K2 슬랙 정리에서 빈 요소로 사라지지 않는 공백 문단으로 구역을 나눈다');
  const kpt = { keep: [it("가"), it("세부", 1)], problem: [], tries: [it("나")] };
  eq(M.retroSlackText(kpt), "• Keep — 계속 유지할 것\n    ◦ 가\n        ▪ 세부\n• Problem — 아쉬웠거나 막혔던 것\n• Try — 다음번에 시도할 액션\n    ◦ 나", "K3 회고 글 — 팀 템플릿 꼴(칸 제목 아래 한 단 · 세부는 두 단)");
  eq(M.parseLines(M.retroSlackText(kpt)).map((x) => [x.head, x.l]), [["keep", 0], [null, 1], [null, 1], ["problem", 0], ["try", 0], [null, 1]], "K4 복사한 회고 글을 다시 붙여 넣으면 칸 제목과 단을 그대로 알아본다");
  ok(M.retroSlackHtml(kpt).includes("<li><b>Problem — 아쉬웠거나 막혔던 것</b></li>") && M.retroSlackHtml(kpt).includes("<ul><li>가<ul><li>세부</li></ul></li></ul>"), "K5 회고 서식 글 — 빈 칸은 제목만 · 세부는 안쪽 목록", M.retroSlackHtml(kpt));
  // ───────── #6639 우선순위 알약 · 백로그 (사양 엣지 표 — 한 행 = 단언 하나 이상) ─────────
  //  새 셈이 모듈에 없으면(고치기 전 코드) 여기서 빨간불이 나고 아래 값 단언은 건너뛴다.
  const NEW = ["priorityPill", "backlogFilter", "backlogCounts", "backlogMove", "openCycles", "pickTargetCycle", "backlogStackers", "stackerOf", "backlogUseLanes", "backlogAge", "stackedDay", "backlogSumKey", "mmdd"];
  ok(NEW.every((n) => typeof M[n] === "function"), "Q0 우선순위 알약 · 백로그의 셈이 모듈에 있다", NEW.filter((n) => typeof M[n] !== "function"));
  if (NEW.every((n) => typeof M[n] === "function")) {
    // Q — 우선순위 알약(12/18 회의 «보통은 왜 라벨이 안 붙어»)
    eq(["urgent", "high", "normal", "low"].map((p) => M.priorityPill(p)), [{ label: "긴급", tone: "bad" }, { label: "높음", tone: "watch" }, { label: "보통", tone: "" }, { label: "낮음", tone: "" }],
      "Q1 우선순위가 있으면 넷 다 알약 — 긴급 bad · 높음 watch · 보통 · 낮음은 색 없이");
    eq([M.priorityPill(null), M.priorityPill(undefined), M.priorityPill("")], [null, null, null], "Q2 우선순위를 정하지 않은 항목은 알약이 없다");
    eq(M.priorityPill("p0"), { label: "p0", tone: "" }, "Q3 모르는 우선순위는 적힌 글 그대로 · 색 없이");

    const bi = (id, priority, extra = {}) => item(id, "planned", { cycle_id: null, priority, sort: 0, ...extra });
    // ST — 쌓은 사람별로 나누기와 칸 차례(고친 안 · 원준 2026-12-21 «누가 쌓느냐만 구분해서»)
    const people = [{ id: "m-a", name: "가람" }, { id: "m-b", name: "나래" }, { id: "m-c", name: "다온" }, { id: "agent-raon", name: "라온", kind: "agent" }];
    const by = (id, who, extra = {}) => bi(id, null, { created_by: who, ...extra });
    const cols = (list, me, ppl = people, faces) => M.backlogStackers(list, me, ppl, faces).map((c) => [c.key, c.items.map((x) => x.id)]);
    const mixed = [by(1, "agent:raon", { owner: R }), by(2, "m-c"), by(3, "m-b"), by(4, "m-a"), by(5, "m-b"), by(6, "m-c")];
    eq(cols(mixed, "m-b"), [["m-b", [3, 5]], ["m-a", [4]], ["m-c", [2, 6]], ["agent:raon", [1]]], "ST1 칸 차례는 나 → 다른 사람(이름 가나다) → 에이전트");
    eq(cols(mixed, "m-c"), [["m-c", [2, 6]], ["m-a", [4]], ["m-b", [3, 5]], ["agent:raon", [1]]], "ST1 «나» 가 바뀌면 그 사람 칸이 맨 앞으로 온다(이름순과 상관없이)");
    //  이름순이 id 순과 다르고, 에이전트의 이름(가온)이 사람들보다 앞서는 판 — 그래도 에이전트는 사람 뒤에 선다.
    const G = { kind: "agent", id: "agent:gaon", key: "gaon", name: "가온", member_id: "agent-gaon" };
    const people2 = [{ id: "u-1", name: "하람" }, { id: "u-2", name: "가을" }, { id: "u-3", name: "마루" }, { id: "u-4", name: "나무" }];
    eq(cols([by(1, "u-1"), by(2, "agent:gaon", { owner: G }), by(3, "u-2"), by(4, "u-3"), by(5, "u-4")], "u-3", people2), [["u-3", [4]], ["u-2", [3]], ["u-4", [5]], ["u-1", [1]], ["agent:gaon", [2]]],
      "ST1 다른 사람은 id 가 아니라 이름 가나다순(가을 · 나무 · 하람) · 이름이 앞서는 에이전트(가온)도 사람 뒤");
    eq(cols([by(1, "m-a"), by(2, "m-b")], "m-c"), [["m-c", []], ["m-a", [1]], ["m-b", [2]]], "ST2 내 칸은 쌓은 일이 없어도 맨 앞에 선다(한 줄 더하기가 거기 있다)");
    eq(cols([by(1, "m-a")], "m-b").map((c) => c[0]), ["m-b", "m-a"], "ST2 남의 칸은 쌓은 일이 있을 때만 선다(다온 · 라온 칸은 없다)");
    eq([cols([by(1, "m-b"), by(2, "m-a")], ""), cols([by(1, "m-b"), by(2, "m-a")], null)], [[["m-a", [2]], ["m-b", [1]]], [["m-a", [2]], ["m-b", [1]]]], "ST3 내가 누구인지 모르면 내 칸 없이 이름순으로만");
    eq(cols([by(1, "m-a", { sort: 5 }), by(2, "m-a", { sort: 1 }), by(3, "m-a", { sort: 1 }), by(4, "m-a", { sort: 0 })], "m-a"), [["m-a", [4, 2, 3, 1]]], "ST4 칸 안은 서버와 같은 차례(sort 다음 번호)");
    const sc = M.backlogStackers(mixed, "m-b", people);
    eq(sc.map((c) => [c.who.name, c.me, c.who.agent]), [["나래", true, false], ["가람", false, false], ["다온", false, false], ["라온", false, true]], "ST5 칸 머리 — 이름은 명부에서, 내 칸에만 «나», 에이전트 칸에만 «에이전트»");
    eq(sc[3].who, { id: "agent:raon", name: "라온", agent: true, member_id: "agent-raon" }, "ST6 'agent:<key>' 가 쌓은 일 — 이름과 얼굴 열쇠(이어진 구성원)는 항목에 실린 얼굴에서 찾는다");
    eq(M.stackerOf("agent:nuri", people, [by(1, "agent:nuri")]), { id: "agent:nuri", name: "nuri", agent: true, member_id: null }, "ST6 얼굴을 못 찾은 에이전트는 key 를 이름으로(그래도 에이전트 칸)");
    eq(cols([by(1, "agent-raon"), by(2, "m-c"), by(3, "agent:zed")], "m-a"), [["m-a", []], ["m-c", [2]], ["agent-raon", [1]], ["agent:zed", [3]]], "ST7 에이전트인 구성원이 쌓은 일도 에이전트 쪽(사람 뒤) · 에이전트끼리는 이름순(라온 < zed, 한글이 먼저)");
    eq([M.stackerOf("m-zz", people, []), M.stackerOf(null, people, []), M.stackerOf(undefined)], [{ id: "m-zz", name: "m-zz", agent: false, member_id: "m-zz" }, { id: "", name: "알 수 없음", agent: false, member_id: null }, { id: "", name: "알 수 없음", agent: false, member_id: null }],
      "ST8 명부에 없는 사람은 적힌 글 그대로 · 쌓은 쪽이 빈 항목은 «알 수 없음»");
    eq(cols([by(1, undefined), by(2, "m-a")], "m-b"), [["m-b", []], ["m-a", [2]], ["", [1]]], "ST8 쌓은 쪽이 빈 항목도 사라지지 않고 제 칸에 선다");
    eq(M.backlogStackers([by(7, "agent:raon")], "m-a", people, mixed).find((c) => c.key === "agent:raon").who.name, "라온", "ST9 거르기로 줄어든 목록이어도 이름은 전체 항목의 얼굴에서 찾는다");
    eq(cols([by(1, "x-2"), by(2, "x-1")], "", [{ id: "x-1", name: "하늘" }, { id: "x-2", name: "하늘" }]), [["x-1", [2]], ["x-2", [1]]], "ST10 이름이 같으면 id 순으로 늘 같은 차례");

    // LN — 사람마다 한 줄로 바꿀지(칸 하나가 260px 보다 좁아질 때)
    eq([1, 2, 3, 4, 5, 6, 8].map((n) => M.backlogUseLanes(n, 1300)), [false, false, false, false, false, true, true], "LN1 넓은 화면(1300px)에서는 다섯 명까지 칸, 여섯 명부터 사람별 줄");
    eq([M.backlogUseLanes(5, 1300), M.backlogUseLanes(5, 1299), M.backlogUseLanes(4, 1040), M.backlogUseLanes(4, 1039)], [false, true, false, true], "LN2 경계 — 칸 하나가 꼭 260px 이면 칸, 그보다 좁으면 줄");
    eq([M.backlogUseLanes(3, 358, 390), M.backlogUseLanes(8, 358, 390), M.backlogUseLanes(8, 600, 640), M.backlogUseLanes(8, 601, 641)], [false, false, false, true], "LN3 좁은 화면(애자일 칸 640px 이하)은 사람이 많아도 칸을 위아래로 쌓는다");
    eq([M.backlogUseLanes(3, 700), M.backlogUseLanes(3, 600)], [true, false], "LN3 애자일 칸의 폭을 따로 안 주면 칸들의 폭으로 본다");
    eq([M.backlogUseLanes(0, 1300), M.backlogUseLanes(6, 0), M.backlogUseLanes(6, 0, 1300)], [false, false, false], "LN4 칸이 없거나 폭을 아직 못 쟀으면 칸으로 둔다");
    eq([M.backlogUseLanes(5, 1320, 1400, true), M.backlogUseLanes(5, 1320, 1400, false), M.backlogUseLanes(5, 1324, 1400, true), M.backlogUseLanes(5, 1299, 1400, true)], [true, false, false, true], "LN5 이미 줄이면 폭이 24px 더 넓어져야 칸으로 돌아간다(스크롤 막대 폭만큼 경계에서 오락가락하지 않게)");

    // AG — 쌓은 날 · 2주 넘음
    eq([M.backlogAge("2026-12-18", "2026-12-21"), M.backlogAge("2026-12-02", "2026-12-21")], [{ day: "2026-12-18", label: "12/18", old: false }, { day: "2026-12-02", label: "12/02 · 2주 넘음", old: true }], "AG1 쌓은 날은 «MM/DD», 14일을 넘기면 «MM/DD · 2주 넘음»");
    eq([M.backlogAge("2026-12-07", "2026-12-21").old, M.backlogAge("2026-12-06", "2026-12-21").old, M.backlogAge("2026-12-21", "2026-12-21").old], [false, true, false], "AG2 경계 — 꼭 14일째는 아직 아니고 15일째부터 2주 넘음");
    eq([M.backlogAge("2026-12-28", "2027-01-11").old, M.backlogAge("2026-12-28", "2027-01-12")], [false, { day: "2026-12-28", label: "12/28 · 2주 넘음", old: true }], "AG3 달 · 해를 넘겨도 날수로 센다");
    eq([M.backlogAge(null, "2026-12-21"), M.backlogAge(undefined, "2026-12-21"), M.backlogAge("", "2026-12-21"), M.backlogAge("어제", "2026-12-21")], [null, null, null, null], "AG4 쌓은 날을 모르면 곁말이 없다(옛 서버 · 못 읽는 값)");
    const at = new Date(2026, 11, 2, 23, 30).toISOString(), at0 = new Date(2026, 11, 3, 0, 10).toISOString();
    eq([M.stackedDay(at), M.stackedDay(at0), M.backlogAge(at, "2026-12-21").label], ["2026-12-02", "2026-12-03", "12/02 · 2주 넘음"], "AG5 서버가 주는 시각(created_at)은 보는 사람의 달력 날짜로 읽는다(자정 앞뒤)");
    eq([M.mmdd("2026-01-05"), M.mmdd("2026-12-22"), M.mmdd(null)], ["01/05", "12/22", ""], "AG6 «MM/DD» 는 두 자리씩");

    // SK — 한눈에 보기를 켠 것은 사람마다 기억
    ok(M.backlogSumKey("m-a") !== M.backlogSumKey("m-b") && M.backlogSumKey("m-a").includes("m-a") && M.backlogSumKey("m-a") === M.backlogSumKey("m-a"), "SK1 기억하는 자리(localStorage 키)에 구성원 id 가 들어 사람마다 다르다", [M.backlogSumKey("m-a"), M.backlogSumKey("m-b")]);
    ok(M.backlogSumKey("") === M.backlogSumKey(null) && M.backlogSumKey("") !== M.backlogSumKey("m-a") && !/:$/.test(M.backlogSumKey("")), "SK2 내가 누구인지 모를 때도 키가 비지 않는다", M.backlogSumKey(""));

    // BF — 거르기(구분 · 글 찾기만. 맡은 쪽으로는 거르지 않는다)
    const goal = { id: 7, statement: "매출 올리기" }, hid = { id: 8, statement: "비밀 목적", hidden: true };
    const fs = [bi(1, "high", { owner: A, statement: "Slack 팀 에이전트 MVP" }), bi(2, "normal", { owner: B, with: [A], track: "fundamental", statement: "비용 구조 정하기", detail_md: "고객 계정 연결" }),
      bi(3, null, { statement: "SNS 계정 만들기", goal }), bi(4, "low", { owner: R, statement: "온보딩 채팅창", goal: hid })];
    const ids = (f) => M.backlogFilter(fs, f).map((x) => x.id);
    eq([ids({}), ids({ track: "", q: "  " })], [[1, 2, 3, 4], [1, 2, 3, 4]], "BF1 거르기가 비어 있으면 전부 · 차례 그대로");
    eq([ids({ owner: "m-a" }), ids({ owner: "(none)" })], [[1, 2, 3, 4], [1, 2, 3, 4]], "BF2 맡은 쪽으로는 거르지 않는다(백로그는 맡기는 자리가 아니다)");
    eq([ids({ track: "fundamental" }), ids({ track: "sprint" })], [[2], [1, 3, 4]], "BF4 구분으로 거른다");
    eq([ids({ q: "SLACK mvp" }), ids({ q: "에이전트 비용" }), ids({ q: "고객" }), ids({ q: "매출" }), ids({ q: "비밀" })], [[1], [], [2], [3], []],
      "BF5 글 찾기 — 낱말이 모두 들어야 하고 대소문자를 가리지 않으며 자세한 내용 · 목적도 본다(볼 수 없는 목적은 안 본다)");
    eq([ids({ track: "fundamental", q: "비용" }), ids({ track: "sprint", q: "비용" })], [[2], []], "BF6 거르기 둘은 함께 걸린다");

    // BC — 한눈에 판
    const T = "2026-12-21";
    eq(M.backlogCounts([bi(1, "urgent", { created_at: "2026-12-18" }), bi(2, "high", { owner: A, created_at: "2026-12-02" }), bi(3, "high", { owner: A, status: "proposed", created_at: "2026-12-07" }), bi(4, "normal", { owner: B, created_at: "2026-11-27" }),
      bi(5, null), bi(6, null, { owner: B, status: "proposed", created_at: "2026-12-06" }), bi(7, "p0", { created_at: "2026-12-20" })], T),
      { total: 7, hot: 3, unprioritized: 3, proposed: 2, old: 3 }, "BC1 한눈에 판의 수 — 전체 · 긴급과 높음 · 우선순위를 안 정한 일(모르는 값 포함) · 받을 제안 · 2주 넘게 쌓인 일(14일째는 아직)");
    eq(Object.keys(M.backlogCounts([bi(1, "urgent")], T)).sort(), ["hot", "old", "proposed", "total", "unprioritized"], "BC2 «맡은 쪽 없는 일» 은 세지 않는다(판에서 뺐다)");
    eq(M.backlogCounts([], T), { total: 0, hot: 0, unprioritized: 0, proposed: 0, old: 0 }, "BC3 백로그가 비면 전부 0");
    eq(M.backlogCounts([bi(1, null), bi(2, null, { created_at: null })], T).old, 0, "BC4 쌓은 날을 모르는 일은 2주 넘은 일로 세지 않는다");

    // BT — 넣을 주기
    const cy = (id, a, b, status) => ({ id, title: `주기 ${id}`, period: [a, b], status });
    const cs = [cy(4, "2026-12-28", "2027-01-03", "planned"), cy(3, "2026-12-21", "2026-12-27", "active"), cy(2, "2026-12-14", "2026-12-20", "closed"), cy(1, "2026-12-07", "2026-12-13", "active")];
    eq(M.openCycles(cs).map((c) => c.id), [1, 3, 4], "BT1 넣을 수 있는 주기는 열린 것(계획 중 · 진행 중)만 · 이른 것부터");
    eq(M.pickTargetCycle(cs, "2026-12-23")?.id, 3, "BT2 오늘을 품은 주기가 열려 있으면 그것");
    eq([M.pickTargetCycle(cs, "2026-12-27")?.id, M.pickTargetCycle(cs, "2026-12-21")?.id], [3, 3], "BT2 주기의 첫날 · 끝날도 그 주기가 품는다");
    eq(M.pickTargetCycle([cy(2, "2026-12-14", "2026-12-20", "closed"), cy(5, "2026-12-28", "2027-01-03", "planned"), cy(1, "2026-12-01", "2026-12-06", "active")], "2026-12-18")?.id, 5,
      "BT3 오늘을 품은 주기가 닫혔으면 가장 가까운 열린 주기(10일 뒤 < 12일 앞)");
    eq(M.pickTargetCycle([cy(5, "2026-12-28", "2027-01-03", "planned"), cy(1, "2026-12-07", "2026-12-13", "active")], "2026-12-16")?.id, 1, "BT4 지난 열린 주기가 더 가까우면 그것(3일 앞 < 12일 뒤)");
    eq(M.pickTargetCycle([cy(1, "2026-12-07", "2026-12-13", "active"), cy(5, "2026-12-19", "2026-12-25", "planned")], "2026-12-16")?.id, 5, "BT5 거리가 같으면 올 주기");
    eq([M.pickTargetCycle([cy(2, "2026-12-14", "2026-12-20", "closed")], "2026-12-16"), M.pickTargetCycle([], "2026-12-16")], [null, null], "BT6 열린 주기가 없으면 없음(새 주기 만들기 단추 자리)");
    eq(M.pickTargetCycle([cy(8, "2026-12-14", "2026-12-27", "planned"), cy(9, "2026-12-15", "2026-12-21", "active")], "2026-12-16")?.id, 9, "BT7 오늘을 품은 열린 주기가 둘이면 진행 중인 것(더 길게 남은 계획 중 주기가 아니라)");

    // BM — 끌어다 놓은 뒤 보낼 고침(같은 칸 안에서 차례만 · 바뀐 항목만)
    const three = [by(1, "m-a", { sort: 0 }), by(2, "m-a", { sort: 0 }), by(3, "m-a", { sort: 0 }), by(9, "m-b", { sort: 0 })];
    //  고침을 적용하면 칸의 차례가 바란 대로 되나 — 서버와 같은 차례(sort, id)로 다시 세운다.
    const after = (list, ch, key) => M.backlogStackers(list.map((x) => { const c = ch.find((y) => y.id === x.id); return c ? { ...x, sort: c.sort } : x; }), "", people)
      .find((c) => c.key === key).items.map((x) => x.id);
    const m1 = M.backlogMove(three, 3, "m-a", 1);
    eq([m1, after(three, m1, "m-a")], [[{ id: 3, sort: -1 }], [3, 1, 2]], "BM1 같은 칸 맨 앞으로 — 옮긴 항목 하나만 고친다");
    const m2 = M.backlogMove(three, 1, "m-a", null);
    eq([m2, after(three, m2, "m-a")], [[{ id: 1, sort: 1 }], [2, 3, 1]], "BM2 같은 칸 맨 끝으로 — 옮긴 항목 하나만");
    const m3 = M.backlogMove(three, 1, "m-a", 3);
    eq([m3, after(three, m3, "m-a")], [[{ id: 1, sort: 1 }, { id: 3, sort: 1 }], [2, 1, 3]], "BM3 사이에 빈 차례가 없으면 뒤 항목을 밀고, 민 것까지만 보낸다");
    eq([M.backlogMove(three, 2, "m-a", 3), M.backlogMove(three, 2, "m-a", 2), M.backlogMove(three, 3, "m-a", null)], [[], [], []], "BM4 제자리에 놓으면 보낼 것이 없다(바로 뒤 카드 앞 · 자기 자리 · 이미 맨 끝)");
    eq([M.backlogMove(three, 2, "m-b", null), M.backlogMove(three, 2, "m-b", 9), M.backlogMove(three, 9, "m-a", 1), M.backlogMove(three, 9, "agent:raon", null)], [[], [], [], []], "BM5 다른 사람 칸에는 놓을 수 없다(쌓은 사람은 바뀌지 않는다 · 보낼 것이 없다)");
    ok([m1, m2, m3].flat().every((c) => isDeepStrictEqual(Object.keys(c).sort(), ["id", "sort"])), "BM6 고침은 차례(sort)만 싣는다 — 우선순위 · 맡은 쪽은 건드리지 않는다", [m1, m2, m3]);
    const gap = [by(1, "m-a", { sort: 10 }), by(2, "m-a", { sort: 20 }), by(3, "m-a", { sort: 30 }), by(4, "m-b", { sort: 15 })];
    const m8 = M.backlogMove(gap, 3, "m-a", 2);
    eq([m8, after(gap, m8, "m-a"), after(gap, m8, "m-b")], [[{ id: 3, sort: 10 }], [1, 3, 2], [4]], "BM8 사이에 빈 차례가 있으면 옮긴 항목 하나만 고친다(남의 칸 항목의 sort 는 셈에 끼지 않는다)");
    eq([M.backlogMove(three, 77, "m-a", null), M.backlogMove([], 1, "m-a", null)], [[], []], "BM9 없는 항목이면 아무것도 안 보낸다");
    const m10 = M.backlogMove(three, 1, "m-a", 77);
    eq(after(three, m10, "m-a"), [2, 3, 1], "BM10 놓은 자리의 카드를 못 찾으면(거르기 · 그사이 사라짐) 맨 끝");
    const m11 = M.backlogMove(three, 1, "m-a", 9);
    eq(after(three, m11, "m-a"), [2, 3, 1], "BM11 놓을 자리가 다른 칸의 카드로 오면 내 칸 맨 끝(그 카드는 안 건드린다)");
    ok(!m11.some((c) => c.id === 9), "BM11 다른 칸의 카드는 고침에 들지 않는다", m11);
    const nob = [by(1, undefined, { sort: 0 }), by(2, null, { sort: 0 })];
    eq(M.backlogMove(nob, 1, "", null), [{ id: 1, sort: 1 }], "BM12 쌓은 쪽이 빈 항목끼리도 한 칸으로 차례를 바꾼다");
  }
}

// ───────────────────────── S. 셸 배선 ─────────────────────────
{
  const APPS = code(read("web/v2/apps.ts"));
  const row = (APPS.match(/\{ key: 'agile',[^\n]*\}/) || [""])[0];
  ok(/route: 'agile'/.test(row) && /kind: 'native'/.test(row) && /icon: 'agile'/.test(row) && /title: '애자일'/.test(row) && /needs: 'agile'/.test(row), "S1 앱 표에 애자일 앱 한 줄(주소 agile · native · 아이콘 agile · 제 스위치)", row.slice(0, 120));
  let pkg = null;
  try { pkg = JSON.parse(read("apps/builtin/agile/lively-app.json")); } catch { /* 아래 단언이 빨간불 */ }
  ok(!!pkg && pkg.id === "agile" && pkg.system?.renderer === "agile" && pkg.system?.route === "#/agile" && pkg.instances?.project === "global" && pkg.instances?.multiplicity === "single", "S2 빌트인 패키지 — 전역 · 하나 · 렌더러 agile · 주소 #/agile", pkg && pkg.system);
  ok(/APP_SYSTEM_RENDERERS = \[[^\]]*"agile"[^\]]*\]/.test(code(read("src/apps/manifest.ts"))), "S3 매니페스트가 받는 렌더러 목록에 agile 이 있다");
  ok(/agile: \{ kind: "app", appId: "agile"/.test(code(read("web/v2/shell-surfaces.ts"))), "S4 셸 대장 — #/agile 은 앱 agile 의 화면");
  const MAIN = code(read("web/v2/main.ts"));
  const branch = (MAIN.match(/else if \(page === 'agile'\) \{[\s\S]*?\n {4}\} else if/) || [""])[0];
  ok(/ensureSingletonAppInstance\('agile'/.test(branch) && /void openAppScreen\(tab\.center, 'agile',/.test(branch) && /markActive\('agile'\)/.test(branch) && /featureOn\('agile'\)/.test(branch) && !/agent_record/.test(branch),
    "S5 라우터 — #/agile 갈래가 스위치를 보고 인스턴스를 확보하고 화면을 그린다", branch.slice(0, 80));
  ok(/agile: '#\/agile'/.test(MAIN), "S5 앱 인스턴스의 정본 주소가 #/agile");
  ok(/s0 === 'agile'/.test(code(read("web/lib/side-owner.ts"))), "S6 사이드바의 주인 판정이 #/agile 을 안다");
  const SEED = code(read("src/apps/seed.ts")), SWITCH = code(read("src/capabilities/record-switch.ts"));
  const BUILTIN_SWITCHES = code(read("src/apps/builtin-switches.ts"));
  ok(/\[AGILE_APP_ID, agileEnabled\]/.test(BUILTIN_SWITCHES) && /if \(!await \(deps\.builtinAppOn \?\? builtinAppOn\)\(id\)\)/.test(SEED)
    && /only: \[AGENT_RECORD_APP_ID, AGILE_APP_ID\]/.test(SWITCH), "S6 빌트인 패키지는 제 스위치에 묶이고(#6805 — 기본은 켜짐, 끈 곳에는 깔지 않는다), 켜는 그 자리에서 함께 깔린다");
  const AGILE_UI = code(read("apps/builtin/agile/ui/app.ts"));
  ok(/if \(!featureOn\('agile'\)\) \{/.test(AGILE_UI) && !/featureOn\('agent_record'\)/.test(AGILE_UI), "S7 주소로 곧장 들어와도 제 스위치를 본다");
  const CSS = read("apps/builtin/agile/ui/agile.css").replace(/\/\*[\s\S]*?\*\//g, "");
  ok(CSS.length > 2000 && !/#[0-9a-fA-F]{3,8}\b/.test(CSS) && !/rgba?\(|hsla?\(/.test(CSS), "S7 화면 스타일은 색을 직접 적지 않고 토큰만 쓴다", (CSS.match(/#[0-9a-fA-F]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)/g) || []).slice(0, 5));
  //  이름이 셸과 부딪치지 않게 — 화면의 모든 규칙이 aj- 이름 아래에 있다(옮겨 온 앱의 .card · .chip · .seg 가 셸 것을 덮지 않는다).
  const sels = [...CSS.replace(/@(?:container|media|supports)[^{]*\{/g, "").matchAll(/(^|\})\s*([^{}@]+)\{/g)].map((m) => m[2].trim()).filter((x) => x && !/^(from|to|\d+%)/.test(x));
  const loose = sels.flatMap((x) => x.replace(/\([^()]*\)/g, "").split(",")).map((x) => x.trim()).filter((x) => !/\.aj-/.test(x) && !/^:root/.test(x));
  ok(sels.length > 200 && !loose.length, "S7 모든 선택자가 aj- 이름을 품는다(셸 이름과 부딪치지 않는다)", loose.slice(0, 5));

  //  화면이 부르는 주소가 서버의 도구 정의(record-spec · 앱의 server/specs)에 같은 방법으로 있다 — 주소 이름을 한쪽만 바꾸면 여기서 빨간불.
  const norm = (p) => p.replace(/\$\{[^}]*\?[^}]*\}/g, "").replace(/\?.*$/, "").replace(/\$\{[^}]*\}/g, ":x").replace(/:[a-z_]+/g, ":x");
  const routes = new Set([...(read("src/capabilities/record-spec.ts") + read("apps/builtin/agile/server/specs.ts")).matchAll(/rest: \{ method: "(GET|POST)", path: "([^"]+)" \}/g)].map((m) => `${m[1]} ${norm(m[2])}`)
    .concat([...read("apps/builtin/agile/server/slack-read.ts").matchAll(/method: "(GET|POST)", paths: \["([^"]+)"\]/g)].map((m) => `${m[1]} ${norm(m[2])}`)));
  const calls = [];
  for (const m of UI.matchAll(/\bapi\((`|')(\/api\/ui\/record\/[^`']*)\1/g)) calls.push(`GET ${norm(m[2])}`);
  for (const m of UI.matchAll(/\bpost\((`|')(\/api\/ui\/record\/[^`']*)\1/g)) calls.push(`POST ${norm(m[2])}`);
  ok(routes.size >= 40, "S8 서버 정의에서 주소를 읽었다(관측 장치가 살아 있다)", routes.size);
  ok(calls.length >= 15 && calls.every((c) => routes.has(c)), "S8 화면이 부르는 주소가 전부 서버 정의에 같은 방법으로 있다", calls.filter((c) => !routes.has(c)));
  const need = ["GET /api/ui/record/plan", "GET /api/ui/record/plan/items/:x", "GET /api/ui/record/plan/unlinked", "GET /api/ui/record/scrum", "GET /api/ui/record/retro", "GET /api/ui/record/goals",
    "POST /api/ui/record/plan/cycles", "POST /api/ui/record/plan/items", "POST /api/ui/record/plan/items/:x/links", "POST /api/ui/record/scrum", "POST /api/ui/record/retro"];
  ok(need.every((c) => calls.includes(c)), "S8 화면이 읽기 여섯과 쓰기 다섯을 전부 부른다", need.filter((c) => !calls.includes(c)));
  const planTools = ["plan_board", "plan_item_get", "plan_unlinked", "scrum_get", "retro_get", "plan_cycle_set", "plan_item_set", "plan_item_link", "scrum_write", "retro_write"];
  ok(!!pkg && planTools.every((t) => pkg.permissions?.tools?.includes(t)), "S9 빌트인 패키지의 도구 목록에 계획 도구 열이 다 있다", pkg && planTools.filter((t) => !pkg.permissions?.tools?.includes(t)));
  //  계획 항목에서 세션 열기 — 세션은 홈 입력창과 같은 길(spawnSession)로 열고, 그 프로젝트를 «이 항목에서 연 세션» 으로 잇는다.
  const sess = (UI.match(/async function openItemSession[\s\S]*?\n\}/) || [""])[0];
  ok(/import \{[^}]*\bspawnSession\b[^}]*\} from '@lively\/shell'/.test(UI) && /spawnSession\(sessionPromptFor\(x\), \{ projectName: x\.statement, \.\.\.\(typeof node === 'string' \? \{ node \} : node \? \{ run: node \} : \{\}\) \}\)/.test(sess)
    && /pickTaskRun\(/.test(sess) && /pickRunNode\(b, /.test(sess) && /if \(node === null/.test(sess)
    && /\/links`, \{ add_project_ids: \[pid\], via: 'session' \}/.test(sess) && /location\.hash = '#\/s\/'/.test(sess) && /openItemSession\(/.test(UI.replace(sess, "")),
    "S10 서랍의 «이 항목으로 세션 열기» — 홈과 같은 길로 세션을 열고(항목 이름의 프로젝트 · #6023 먼저 실행 컴퓨터를 묻고 그만두면 멈춘다) 그 프로젝트를 via session 으로 이은 뒤 그 세션으로 간다", sess.slice(0, 200));
  //  옮겨 온 화면은 이름마다 aj- 가 붙는다(h() 가 붙인다) — 찾는 쪽 글이 이름을 맨 채로 적으면 null 이라 화면이 통째로 죽는다(2026-12-09 프리뷰에서 실측).
  // ───────── #6639 항목 모달 — 고치고 저장(셈) ─────────
  //  없는 함수를 부르면 시험 파일이 통째로 죽는다(고치기 전 코드 · 변이) — 묶음마다 받아서 빨간불 한 줄로 센다.
  const group = (name, run) => { try { run(); } catch (e) { ok(false, `${name} 셈이 던졌다`, String(e && e.message)); } };
  const item = (id, status, extra = {}) => ({ id, cycle_id: 1, statement: `일 ${id}`, track: "sprint", status, sort: id, owner: null, goal: null, projects: [], progress: { linked: 0, done: 0 }, scrum: { lines: 0, done: 0 }, ...extra });
  const A = { kind: "member", id: "m-a", name: "가람" }, B = { kind: "member", id: "m-b", name: "나래" }, R = { kind: "agent", id: "agent:raon", key: "raon", name: "라온", member_id: "agent-raon" };
  const base = { statement: "매니지드 한도 재설계", detail: "첫 줄\n- 둘째 줄", owner: "m-a", with: ["m-b"], priority: "high", status: "planned", due: "2026-12-17", cycle: "5", track: "sprint", goal: "7", measure: "70" };
  const D = (patch) => ({ ...base, with: [...base.with], ...patch });
  group("DR", () => {
    eq([M.draftChanges(base, D({})), M.draftBody(base, D({}))], [[], null], "DR1 고친 것이 없으면 고친 곳 0 · 보낼 것 없음(null)");
    eq(M.draftBody(base, D({ statement: "  한도\n재설계  " })), { statement: "한도 재설계" }, "DR2 결과 한 줄 — 고친 칸만, 앞뒤 빈칸은 떼고 줄바꿈은 빈칸 하나로");
    eq([M.draftChanges(base, D({ statement: " 매니지드 한도 재설계 ", detail: "첫 줄\r\n- 둘째 줄\n" })), M.draftBody(base, D({ statement: " 매니지드 한도 재설계 " }))], [[], null], "DR3 앞뒤 빈칸 · 줄바꿈 꼴(CRLF)만 다른 글은 고친 것이 아니다");
    eq(M.draftBody(base, D({ detail: "첫 줄\n\n- 둘째 줄\n- 셋째 줄 " })), { detail_md: "첫 줄\n\n- 둘째 줄\n- 셋째 줄" }, "DR4 자세한 내용 — 줄바꿈 그대로(빈 줄 포함) · 끝의 빈칸만 뗀다");
    eq(M.draftBody(base, D({ detail: "  \n " })), { clear: ["detail_md"] }, "DR5 자세한 내용을 비우면 clear 에 싣는다(빈 글을 보내지 않는다)");
    eq([M.draftBody(base, D({ owner: "m-c" })), M.draftBody(base, D({ owner: "" })), M.draftBody(base, D({ owner: "agent:raon" }))], [{ owner: { member: "m-c" } }, { owner: { none: true } }, { owner: { agent: "raon" } }],
      "DR6 맡은 사람 — 구성원 {member} · 비우면 {none:true} · 구성원으로 안 이어진 에이전트 {agent}");
    eq([M.draftBody(base, D({ with: ["m-b", "m-c"] })), M.draftBody(base, D({ with: [] }))], [{ with: [{ member: "m-b" }, { member: "m-c" }] }, { with: [] }], "DR7 함께 하는 사람은 통째로 맞춘다 · 다 빼면 []");
    eq([M.draftChanges(D({ with: ["m-b", "m-c"] }), D({ with: ["m-c", "m-b"] })), M.draftChanges(base, D({ with: ["m-b", "m-b", ""] }))], [[], []], "DR8 함께 하는 사람의 차례만 바뀌거나 같은 사람이 겹친 것은 고친 것이 아니다");
    eq(M.draftBody(base, D({ owner: "m-b" })), { owner: { member: "m-b" }, with: [] }, "DR9 함께 하던 사람이 맡으면 함께 하는 사람에서 빠진다(맡은 사람 · 함께 둘 다 보낸다)");
    eq([M.draftBody(base, D({ priority: "urgent" })), M.draftBody(base, D({ priority: "" }))], [{ priority: "urgent" }, { clear: ["priority"] }], "DR10 우선순위 — 고르면 값 · «정하지 않음» 은 clear");
    eq(M.draftBody(base, D({ status: "done" })), { status: "done" }, "DR11 상태도 다른 칸처럼 저장할 때 보낸다");
    eq([M.draftBody(base, D({ due: "2026-12-24" })), M.draftBody(base, D({ due: "" }))], [{ due_on: "2026-12-24" }, { clear: ["due_on"] }], "DR12 기한 — 고치면 값 · 지우면 clear");
    eq([M.draftBody(base, D({ cycle: "6" })), M.draftBody(base, D({ cycle: "" }))], [{ cycle_id: 6 }, { clear: ["cycle_id"] }], "DR13 주기 — 다른 주기는 번호(수) · 백로그로 빼면 clear");
    eq(M.draftBody(base, D({ track: "fundamental" })), { track: "fundamental" }, "DR14 구분");
    eq([M.draftBody(base, D({ goal: "8", measure: "" })), M.draftChanges(base, D({ goal: "8", measure: "" }))], [{ goal_id: 8 }, ["goal"]], "DR15 목적을 바꾸면 목적만 보낸다(앞 목적의 지표는 서버가 뗀다 · 고친 곳 1)");
    eq(M.draftBody(base, D({ goal: "8", measure: "80" })), { goal_id: 8, measure_id: 80 }, "DR16 목적을 바꾸고 새 지표를 고르면 둘 다");
    eq([M.draftBody(base, D({ goal: "", measure: "" })), M.draftBody(base, D({ goal: "", measure: "70" }))], [{ clear: ["goal_id"] }, { clear: ["goal_id"] }], "DR17 목적을 비우면 goal_id 만 clear(지표는 딸려 비워진다 · measure_id 를 따로 싣지 않는다)");
    eq([M.draftBody(base, D({ measure: "71" })), M.draftBody(base, D({ measure: "" }))], [{ measure_id: 71 }, { clear: ["measure_id"] }], "DR18 목적은 그대로 두고 지표만 — 고르면 값 · 빼면 clear");
    const many = D({ statement: "한도 재설계 끝내기", priority: "", status: "active", due: "", with: ["m-b", "m-c"], detail: "" });
    eq(M.draftBody(base, many), { statement: "한도 재설계 끝내기", with: [{ member: "m-b" }, { member: "m-c" }], status: "active", clear: ["detail_md", "priority", "due_on"] }, "DR19 여러 칸을 한 번에 — 바뀐 칸만 body 하나에, 비운 칸은 clear 한 줄에");
    eq(M.draftChanges(base, many), ["statement", "with", "priority", "status", "due", "detail"], "DR20 고친 곳은 화면의 차례로 센다(«고친 곳 6»)");
    ok(!("owner" in M.draftBody(base, many)) && !("cycle_id" in M.draftBody(base, many)) && !("track" in M.draftBody(base, many)), "DR21 안 고친 칸(맡은 사람 · 주기 · 구분)은 싣지 않는다", M.draftBody(base, many));
    eq([M.draftProblem(D({ statement: " \n " })), M.draftProblem(base), M.draftBody(base, D({ statement: "", priority: "low" }))], ["제목을 적어 주세요", null, { priority: "low" }], "DR22 제목은 비울 수 없다(막는 까닭 «제목을 적어 주세요» · 빈 제목은 body 에 싣지 않는다)");
    eq([M.DRAFT_LABEL.statement, M.draftProblem(D({ statement: "한 글자" }))], ["제목", null], "DR23 그 칸의 이름은 «제목» · 한 글자라도 적으면 막지 않는다");
    eq(Object.keys(M.DRAFT_LABEL).sort(), Object.keys(base).sort(), "DR23 칸 이름표가 모달의 칸과 같다");
  });
  group("DO", () => {
    const srv = item(39, "done", { cycle_id: 5, statement: "매니지드 한도 재설계", detail_md: "첫 줄", priority: "high", due_on: null, owner: A, with: [B, R], goal: { id: 7, hidden: true }, measure: { id: 70, label: "지표" } });
    eq(M.itemDraftOf(srv), { statement: "매니지드 한도 재설계", detail: "첫 줄", owner: "m-a", with: ["m-b", "agent-raon"], priority: "high", status: "done", due: "", cycle: "5", track: "sprint", goal: "7", measure: "70" },
      "DO1 서버의 항목 → 모달의 칸(구성원으로 이어진 에이전트는 그 구성원 id · 볼 수 없는 목적도 번호는 든다)");
    eq(M.itemDraftOf(item(1, "planned", { cycle_id: null, owner: null })), { statement: "일 1", detail: "", owner: "", with: [], priority: "", status: "planned", due: "", cycle: "", track: "sprint", goal: "", measure: "" }, "DO2 빈 칸은 빈 글 · 주기 없는 항목의 주기는 ''");
    eq([M.ownerToken({ kind: "agent", id: "agent:coach", key: "coach", name: "코치", member_id: null }), M.ownerToken({ kind: "agent", id: "agent:coach", name: "코치" }), M.ownerToken(null)], ["agent:coach", "agent:coach", ""], "DO3 구성원으로 안 이어진 에이전트는 'agent:<key>'(key 가 없으면 id 에서) · 없으면 ''");
    eq(M.draftBody(M.itemDraftOf(srv), M.itemDraftOf(srv)), null, "DO4 불러온 그대로면 보낼 것이 없다");
  });
  group("NB", () => {
    eq(M.blankDraft({ status: "active", owner: "m-a", cycle: "6" }), { statement: "", detail: "", owner: "m-a", with: [], priority: "", status: "active", due: "", cycle: "6", track: "sprint", goal: "", measure: "" }, "NB1 새 항목의 빈 칸 — 그 칸의 맡은 사람 · 상태 · 지금 주기만 미리 채운다");
    eq(M.newItemBody(M.blankDraft({ statement: " 새 일 ", owner: "m-a", cycle: "6" })), { statement: "새 일", owner: { member: "m-a" }, track: "sprint", cycle_id: 6 }, "NB2 새로 적기 — 채운 칸만(계획 상태는 싣지 않는다 · 서버 기본)");
    eq(M.newItemBody(M.blankDraft({ statement: "쌓을 일" })), { statement: "쌓을 일", owner: { none: true }, track: "sprint" }, "NB3 백로그에 쌓기 — 주기 없이, 맡은 사람은 {none:true}(안 실으면 서버가 적은 사람으로 채운다)");
    eq(M.newItemBody(D({ status: "active", with: ["m-a", "m-b"], due: "", goal: "7", measure: "70" })), { statement: "매니지드 한도 재설계", owner: { member: "m-a" }, track: "sprint", cycle_id: 5, status: "active", with: [{ member: "m-b" }], detail_md: "첫 줄\n- 둘째 줄", priority: "high", goal_id: 7, measure_id: 70 },
      "NB4 다 채운 새 항목 — 상태 · 함께(맡은 사람은 뺀다) · 자세한 내용 · 우선순위 · 목적과 지표, 빈 기한은 뺀다");
    eq(M.newItemBody(D({ goal: "", measure: "70" })).measure_id, undefined, "NB5 목적 없이 지표만 싣지 않는다");
  });
  group("PI", () => {
    const bk = D({ cycle: "" });
    eq(M.putInBody(bk, bk, 6), { status: "planned", cycle_id: 6 }, "PI1 백로그 항목을 주기에 넣기 — 주기 번호와 «계획»(보드의 [넣기] 와 같은 쓰기)");
    eq(M.putInBody(D({ cycle: "", status: "proposed" }), D({ cycle: "", status: "proposed" }), 6), { cycle_id: 6 }, "PI2 제안은 제안인 채 넣는다(상태를 싣지 않는다)");
    eq(M.putInBody(bk, D({ cycle: "", priority: "urgent", statement: "한도 재설계 마무리" }), 6), { statement: "한도 재설계 마무리", priority: "urgent", status: "planned", cycle_id: 6 }, "PI3 고친 것이 있으면 함께 싣는다(쓰기 한 번)");
    eq(M.putInBody(D({ cycle: "", status: "proposed" }), D({ cycle: "", status: "planned" }), 6), { status: "planned", cycle_id: 6 }, "PI4 제안을 받아 둔 채 넣으면 «계획» 으로");
    eq(M.putInBody(bk, D({ cycle: "5" }), 6).cycle_id, 6, "PI5 주기 칸을 다른 데로 골라 뒀어도 [넣기] 가 가리킨 주기로 간다");
    eq([M.putInBody(D({ cycle: "", status: "active" }), D({ cycle: "", status: "done" }), 6), M.putInBody(D({ cycle: "", status: "active" }), D({ cycle: "", status: "active" }), 6)], [{ status: "done", cycle_id: 6 }, { status: "planned", cycle_id: 6 }],
      "PI6 모달에서 상태를 직접 골랐으면 그 상태로 넣는다(고친 곳에 센 것을 버리지 않는다) · 안 골랐으면 «계획» 으로");
  });
  group("RM", () => {
    eq(M.removeItemBody(34), { id: 34, status: "dropped", clear: ["cycle_id"], close_note: "지움" }, "RM1 지우기 — «버림» 으로 닫고 주기에서 뺀다 · close_note «지움»(어느 목록에도 안 보인다 · 기록은 남는다)");
    eq([M.restoreItemBody({ id: 34, status: "planned", cycle_id: 6 }), M.restoreItemBody({ id: 9, status: "dropped", cycle_id: null })], [{ id: 34, status: "planned", cycle_id: 6 }, { id: 9, status: "dropped" }], "RM2 지우기 되돌리기 — 지우기 전의 상태와 주기로(주기가 없던 것은 주기 없이)");
    eq(M.restoreItemBody({ id: 35, status: "carried_over", cycle_id: 5 }), null, "RM3 넘긴 항목은 되돌릴 길이 없다(null · 화면은 지우기를 내지 않는다)");
    eq([M.restoreItemBody({ id: 7, status: "done", cycle_id: 4 }, true), M.restoreItemBody({ id: 8, status: "planned", cycle_id: null }, true)], [null, { id: 8, status: "planned" }], "RM4 닫힌 주기의 항목은 되돌릴 길이 없다(서버가 닫힌 주기에 다시 넣지 않는다) · 주기 없던 것은 된다");
    eq(M.restoreItemBody({ id: 9, status: "dropped", cycle_id: 6, close_note: "겹치는 일" }), { id: 9, status: "dropped", cycle_id: 6, close_note: "겹치는 일" }, "RM5 닫으며 적어 둔 까닭도 되돌린다");
  });
  group("CV", () => {
    eq([M.closeVerdict(0), M.closeVerdict(1), M.closeVerdict(3)], ["close", "ask", "ask"], "CV1 고친 것이 없으면 닫고, 하나라도 있으면 묻는다");
    eq([M.closeVerdict(0, true), M.closeVerdict(2, true)], ["wait", "wait"], "CV2 보내는 중에는 닫지도 묻지도 않고 기다린다");
  });
  //  확인 창(#6639 · 원준 «저장하지 않은 고침이 있어요는 그냥 모달 하나 띄워 … 보통 저장 취소 삭제 이 정도로 적지 않냐»)
  group("AS", () => {
    const c = M.askSpec("close"), r = M.askSpec("remove"), r0 = M.askSpec("remove", false);
    const at = (spec, side) => spec.buttons.filter((b) => b.side === side).map((b) => b.label);
    eq([c.title, c.text], ["저장하지 않은 내용이 있어요", "저장하지 않고 닫으면 고친 내용이 사라져요."], "AS1 닫기 물음 — 제목 «저장하지 않은 내용이 있어요» · 본문 한 줄");
    eq([at(c, "left"), at(c, "right")], [["저장 안 함"], ["취소", "저장"]], "AS2 닫기 물음의 세 갈래 — 왼쪽 [저장 안 함], 오른쪽 [취소] [저장]");
    eq(c.buttons.map((b) => [b.key, b.tone]), [["discard", ""], ["cancel", ""], ["save", "primary"]], "AS3 세 갈래의 뜻 — 저장 안 함(discard) · 취소(cancel) · 저장(save · 강조는 저장뿐)");
    eq([c.focus, c.submit], ["save", "save"], "AS4 닫기 물음 — 초점은 [저장] · Ctrl/⌘+Enter 는 저장");
    eq([r.title, r.text, M.askSpec("remove", true).text], ["이 항목을 삭제할까요?", "목록에서 사라져요. 바로 되돌릴 수 있어요.", "목록에서 사라져요. 바로 되돌릴 수 있어요."], "AS5 삭제 물음 — «이 항목을 삭제할까요?» · 되돌릴 수 있으면 둘째 문장까지");
    eq(r0.text, "목록에서 사라져요.", "AS6 되돌리기가 없는 항목(닫힌 주기)은 둘째 문장 없이");
    eq([r.buttons.map((b) => [b.key, b.label, b.side, b.tone]), r0.buttons.map((b) => b.label)], [[["cancel", "취소", "right", ""], ["remove", "삭제", "right", "danger"]], ["취소", "삭제"]], "AS7 삭제 물음의 단추 — 오른쪽 [취소] [삭제](빨강) · 왼쪽 단추 없음");
    eq([r.focus, r.submit, r0.focus], ["cancel", null, "cancel"], "AS8 삭제 물음 — 초점은 [취소](Enter 한 번에 지워지지 않는다) · Ctrl/⌘+Enter 로는 지우지 않는다");
    ok([c, r, r0].every((x) => !/—/.test(x.title + x.text) && /요[.?]?$/.test(x.title) && /요\.$/.test(x.text)), "AS9 확인 창의 글은 ~해요 말투 · 줄표(—) 없음");
    eq([M.askDest({ then: "#/agile?c=5&i=40", away: false }, "#/agile?c=5&i=39", "#/agile?c=5"), M.askDest({ then: "#/agile?c=5&i=40", away: true }, "#/agile/scrum", "#/agile?c=5")], ["#/agile?c=5&i=40", "#/agile?c=5&i=40"], "AS10 답한 뒤 — 가려던 곳(앞 · 다음 항목)이 있으면 거기로(주소가 떠나 있어도)");
    eq(M.askDest({ then: null, away: true }, "#/agile/scrum", "#/agile?c=5"), "#/agile/scrum", "AS11 답한 뒤 — 갈 곳 없이 주소가 이미 떠나 있으면(뒤로 가기 · 다른 화면) 지금 주소 그대로");
    eq([M.askDest({ then: null, away: false }, "#/agile?c=5&i=39", "#/agile?c=5"), M.askDest(null, "#/agile?c=5&i=39", "#/agile?c=5")], ["#/agile?c=5", "#/agile?c=5"], "AS12 답한 뒤 — 그 밖(✕ · Esc · 바깥 누르기 · 취소)에는 모달만 닫은 주소로");
  });
  group("SP", () => {
    eq(M.stepItems([39, 40, 41], 40), { prev: 39, next: 41, at: 1, total: 3 }, "SP1 가운데 항목 — 앞 · 다음 · 몇 번째");
    eq([M.stepItems([39, 40, 41], 39), M.stepItems([39, 40, 41], 41)], [{ prev: null, next: 40, at: 0, total: 3 }, { prev: 40, next: null, at: 2, total: 3 }], "SP2 처음에는 앞이, 끝에는 다음이 없다");
    eq([M.stepItems([39, 40], 99), M.stepItems([39, 40], null), M.stepItems([], 1)], [{ prev: null, next: null, at: -1, total: 2 }, { prev: null, next: null, at: -1, total: 2 }, { prev: null, next: null, at: -1, total: 0 }], "SP3 보이는 목록에 없는 항목(다른 주기 · 거르기에 가려짐) · 새 항목은 앞뒤가 없다");
    eq(M.stepItems([1, 2, 1, 3], 1), { prev: null, next: 2, at: 0, total: 3 }, "SP4 두 번 보이는 항목은 처음 자리로 센다");
  });
  group("PO", () => {
    const its = [item(1, "done", { owner: B }), item(2, "planned", { owner: A, with: [B] }), item(3, "active", { owner: B, goal: { id: 7, statement: "목적" } }), item(4, "planned", { owner: null }), item(5, "dropped", { owner: A })];
    eq(M.planOrder("board", its), [2, 4, 3, 1, 5], "PO1 보드 — 칸 차례(계획 → 진행 → 끝냄 → 버림 · 넘김)대로");
    eq(M.planOrder("table", its), [1, 2, 3, 4, 5], "PO2 표 — 온 차례 그대로");
    eq(M.planOrder("people", its), M.peopleGroups(its).flatMap((g) => g.items.map((x) => x.id)).filter((id, k, all) => all.indexOf(id) === k), "PO3 사람별 — 묶음 차례, 함께 하는 사람의 묶음에 또 보이는 항목은 처음 자리");
    ok(M.planOrder("people", its).length === 5 && M.planOrder("goals", its)[0] === 3, "PO4 사람별은 항목을 한 번씩만 · 목적별은 목적 있는 묶음부터", [M.planOrder("people", its), M.planOrder("goals", its)]);
    eq(M.planOrder("board", its, [item(9, "planned", { cycle_id: null }), item(8, "proposed", { cycle_id: null })]), [2, 4, 3, 1, 5, 9, 8], "PO5 아래 백로그 칸의 항목이 그 뒤에 선다");
    eq(M.planOrder("nope", its), M.planOrder("board", its), "PO6 모르는 보기 방식은 보드로");
  });
  group("RB", () => {
    const fresh = D({ priority: "low", status: "done", with: ["m-c"], detail: "다른 사람이 고친 글" });
    eq(M.rebaseDraft(base, D({ statement: "내가 고친 결과" }), fresh), { ...fresh, statement: "내가 고친 결과" }, "RB1 새로 불러오기 — 서버의 새 값을 받되 내가 고친 칸은 그대로");
    eq(M.rebaseDraft(base, D({ detail: "내 글", with: ["m-b", "m-d"] }), fresh), { ...fresh, detail: "내 글", with: ["m-b", "m-d"] }, "RB2 같은 칸을 둘 다 고쳤으면 내 것이 남는다(저장하면 내 값이 간다)");
    eq(M.rebaseDraft(base, D({}), fresh), fresh, "RB3 내가 고친 것이 없으면 서버 값 그대로");
    const out = M.rebaseDraft(base, D({}), fresh);
    out.with.push("x");
    eq(fresh.with, ["m-c"], "RB4 돌려준 칸은 사본이다(서버 값을 건드리지 않는다)");
    eq([M.itemStale("2026-12-18T03:17:31.829Z", "2026-12-21T01:00:00.000Z"), M.itemStale("a", "a"), M.itemStale(null, "a"), M.itemStale("a", undefined)], [true, false, false, false], "RB5 그사이 바뀌었나 — 고친 때가 다르면 바뀐 것 · 못 읽은 값은 바뀐 것으로 치지 않는다");
  });
  group("SC", () => {
    eq([M.statusChoices("planned"), M.statusChoices("done"), M.statusChoices("proposed")], [["planned", "active", "done", "dropped"], ["planned", "active", "done", "dropped"], ["planned", "active", "done", "dropped"]], "SC1 상태 고르기 — 계획 · 진행 · 끝냄 · 버림");
    eq(M.statusChoices("carried_over"), [], "SC2 넘긴 항목은 고르지 않는다");
    eq([M.statusChoices("active", true), M.statusChoices("done", true), M.statusChoices("dropped", true)], [["active", "done", "dropped"], ["done", "dropped"], ["dropped", "done"]], "SC3 닫힌 주기의 항목은 다시 열지 않는다(지금 상태와 끝냄 · 버림만)");
  });
  group("HM", () => {
    const plain = { goal: null, measure: null, projects: [], scrum_lines: [], carried_chain: [], copied_from_id: null };
    eq([M.itemHasMore(plain), M.itemHasMore({ goal: null })], [false, false], "HM1 접어 둔 칸이 다 비었으면 접은 채 연다");
    eq([M.itemHasMore({ ...plain, goal: { id: 7 } }), M.itemHasMore({ ...plain, projects: [{ id: 6639 }] }), M.itemHasMore({ ...plain, scrum_lines: [{}] }), M.itemHasMore({ ...plain, carried_chain: [{}] }), M.itemHasMore({ ...plain, copied_from_id: 3 })], [true, true, true, true, true],
      "HM2 목적 · 실행 · 스크럼 줄 · 몇 주기째 · 복사해 온 항목 가운데 하나라도 있으면 펼친 채 연다");
  });

  const SR = code(read("apps/builtin/agile/ui/scrum-retro.ts"));
  const bare = [...SR.matchAll(/(?:\$|querySelector(?:All)?)\(\s*'([^']*)'/g)].map((m) => m[1]).filter((q) => /[#.][A-Za-z]/.test(q) && /[#.](?!aj-)[A-Za-z]/.test(q.replace(/\[[^\]]*\]/g, "")));
  ok(SR.length > 10000 && !bare.length, "S12 옮겨 온 화면이 찾는 이름(#id · .class)은 모두 aj- 를 단다", bare.slice(0, 8));

  ok(!/importedMark|importedLink|옮겨 옴/.test(UI) && !/\.aj-imp\b/.test(CSS) && /imported_from/.test(UI), "S11(E18) «옮겨 옴» 칩이 어디에도 없다(원준 2026-12-09) — 옮겨 온 표는 자료로만 읽는다",
    [UI.match(/importedMark|importedLink|옮겨 옴/g), CSS.match(/\.aj-imp\b/g)]);
  //  E17 — 팀 보기 동그라미: 내 줄만 버튼(눌러서 끝냄), 남의 줄은 그림. 요일별 칸 · 고른 날 칸 둘 다.
  const SRC_SR = code(read("apps/builtin/agile/ui/scrum-retro.ts"));
  const tg = (SRC_SR.match(/function ownToggle[\s\S]*?\n\}/) || [""])[0];
  ok(/return isMe\(m\) \? function \(n: number\) \{ toggleScrumItem\(m, day, 'plan', n\); \} : null;/.test(tg)
    && (SRC_SR.match(/mark: 'status', fold: true(?:, flow: flow)?, toggle: ownToggle\(m, d\)/g) || []).length === 2,
    "S13(E17) 팀 보기의 할 일 동그라미 — 내 줄이면 누르면 끝냄을 바꾸고 남의 줄은 null(그림) · 요일별 칸과 고른 날 칸 둘 다", tg.slice(0, 160));
  //  가져오기는 옮겨 적기를 replace 없이 부른다 — 이미 적힌 날은 서버가 건너뛴다(화면이 셈을 잘못해도 덮지 않는다).
  const fill = (SRC_SR.match(/function fillSlack[\s\S]*?\n\}/) || [""])[0];
  ok(/post\('\/api\/ui\/record\/plan\/import', \{ source: [^}]*scrum: pl\.rows/.test(fill) && !/replace/.test(fill), "S14 슬랙에서 가져오기는 옮겨 적기를 replace 없이 부른다(있는 날은 서버도 건너뛴다)", fill.slice(0, 200));

  //  ── 주기 닫기 되돌리기 · 다시 열기 (사양: 2026-12-09 «한 번 눌러 통째로 넘어가 되돌릴 수 없었다») ──
  const it = (id, status, to = null, projects = []) => ({ id, status, carried_to_id: to, projects: projects.map((x) => ({ id: x })) });
  const cp = (id, status, cyc = "planned", projects = []) => ({ id, status, cycle: { status: cyc }, projects: projects.map((x) => ({ id: x })) });
  const plan = (items, copies, prev) => M.reopenPlan(items, new Map(copies.map((c) => [c.id, c])), prev);
  eq(plan([it(1, "planned")], []), { steps: [], kept: [] }, "A1 넘김이 아닌 항목은 손대지 않는다");
  eq(plan([it(1, "carried_over", 19)], [cp(19, "planned")]), { steps: [{ orig: 1, copy: 19, origStatus: "planned", addToOrig: [], removeFromCopy: [] }], kept: [] }, "A2 사본이 계획 · 열린 주기면 되가져오고 원래는 계획으로");
  eq(plan([it(2, "carried_over", 20)], [cp(20, "active")]).steps[0]?.origStatus, "active", "A3 넘긴 뒤 진행이 된 사본이면 원래도 진행으로");
  eq(plan([it(2, "carried_over", 20)], [cp(20, "planned")], new Map([[2, "active"]])).steps[0]?.origStatus, "active", "A4 닫기 직전 상태를 알면 그것으로(사본의 계획보다 앞선다)");
  eq(plan([it(3, "carried_over", 21)], [cp(21, "active")], new Map([[99, "planned"]])).steps[0]?.origStatus, "active", "A5 직전 상태 묶음에 이 항목이 없으면 사본 상태를 따른다");
  eq(plan([it(4, "carried_over", 22)], [cp(22, "done")]), { steps: [], kept: [4] }, "A6 다음 주기에서 끝낸 사본은 그대로 둔다");
  eq(plan([it(4, "carried_over", 22)], [cp(22, "dropped")]), { steps: [], kept: [4] }, "A7 버린 사본은 그대로 둔다");
  eq(plan([it(4, "carried_over", 22)], [cp(22, "carried_over")]), { steps: [], kept: [4] }, "A8 또 넘긴 사본은 그대로 둔다");
  eq(plan([it(4, "carried_over", 22)], [cp(22, "planned", "closed")]), { steps: [], kept: [4] }, "A9 사본의 주기가 닫혔으면 그대로 둔다");
  eq(M.reopenPlan([it(4, "carried_over", 22)], new Map([[22, null]])), { steps: [], kept: [4] }, "A10 사본을 못 읽으면 그대로 둔다");
  eq(plan([it(5, "carried_over", null)], []), { steps: [], kept: [] }, "A11 넘김인데 사본을 모르면 되가져오지도 · 남겼다고 세지도 않는다");
  const lk = (o, c) => { const s0 = plan([it(6, "carried_over", 30, o)], [cp(30, "planned", "planned", c)]).steps[0]; return s0 && [s0.addToOrig, s0.removeFromCopy]; };
  eq(lk([5999], [5999]), [[], [5999]], "A12 원래에도 있는 실행은 더하지 않고 사본에서만 뗀다");
  eq(lk([], [7, 8]), [[7, 8], [7, 8]], "A13 사본에만 있는 실행은 원래로 옮겨 잇는다");
  eq(lk([1], [1, 2]), [[2], [1, 2]], "A14 섞이면 새 것만 원래로, 사본에서는 모두 뗀다");
  eq(plan([], []), { steps: [], kept: [] }, "A15 항목이 없으면 할 일이 없다");
  const mix = plan([it(1, "carried_over", 19), it(2, "planned"), it(3, "carried_over", 21), it(4, "carried_over", 22)], [cp(19, "planned"), cp(21, "done"), cp(22, "active")]);
  eq([mix.steps.map((x) => [x.orig, x.origStatus]), mix.kept], [[[1, "planned"], [4, "active"]], [3]], "A16 섞여 있으면 항목마다 따로 가른다");
  const cy = (id, a, b, status = "planned") => ({ id, title: `${a}~${b}`, period: [a, b], status });
  const me = cy(1, "2026-12-07", "2026-12-13", "active");
  eq(M.nextCycleOf(me, [me, cy(5, "2026-12-14", "2026-12-20")])?.id, 5, "B1 뒤 주기가 하나면 그것");
  eq(M.nextCycleOf(me, [cy(6, "2026-12-21", "2026-12-27"), me, cy(5, "2026-12-14", "2026-12-20"), cy(4, "2026-11-30", "2026-12-06", "closed")])?.id, 5, "B2 뒤 주기가 여럿이면 가장 이른 것");
  eq(M.nextCycleOf(me, [me]), null, "B3 뒤 주기가 없으면 null(서버가 같은 길이로 만든다)");
  eq(M.nextCycleOf(me, [me, cy(4, "2026-11-30", "2026-12-06", "closed")]), null, "B4 앞 주기만 있으면 null");
  eq(M.nextCycleOf(me, [me, cy(7, "2026-12-13", "2026-12-19")]), null, "B5 끝날 당일에 시작하는 주기는 뒤가 아니다(엄격)");
  eq(M.nextCycleOf(me, [me, cy(8, "2026-12-14", "2026-12-14")])?.id, 8, "B6 끝날 다음 날 시작하면 뒤 주기다");
  eq(M.nextCycleOf(me, [me, cy(9, "2026-12-14", "2026-12-20", "closed")])?.id, 9, "B7 닫힌 뒤 주기도 고른다(서버가 거절하고 그 까닭을 보인다)");

  //  배선 — 화면이 위 셈을 실제로 쓰고, 닫기는 서랍 한 곳에서만 한다
  const PL = code(read("apps/builtin/agile/ui/app.ts"));
  const fnOf = (src, name) => (src.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`)) || [""])[0];
  const closeD = fnOf(PL, "closeModal"), reopenD = fnOf(PL, "reopenModal"), reopen = fnOf(PL, "reopenCycle");
  const closePosts = [...PL.matchAll(/status: 'closed'/g)].length;
  ok(closePosts === 1 && /status: 'closed', carry_unfinished/.test(closeD), "P1 주기를 닫는 쓰기는 «주기 닫기» 모달 한 곳에만 있다", closePosts);
  ok(/chipBtn\('주기 닫기', \(\) => go\(href\(\{ close: 'cycle'/.test(PL), "P1 도구의 «주기 닫기» 는 모달을 열 뿐이다", PL.match(/chipBtn\('주기 닫기'[^\n]*/)?.[0]);
  ok(/action: \{ label: '되돌리기', run: [\s\S]*reopenCycle\(cycle\.id, prev\)/.test(closeD) && /이 주기에 두기/.test(closeD) && /nextCycleOf\(cycle, cycles\)/.test(closeD),
    "P2 닫는 모달은 넘겨받을 주기를 보이고 «넘기기 · 이 주기에 두기» 를 고르게 하며, 닫은 뒤 [되돌리기] 가 닫기 직전 상태로 되돌린다", closeD.slice(0, 120));
  ok(/reopenPlan\(items, copies, prev\)/.test(reopen) && /status: 'active'/.test(reopen) && /status: 'dropped', clear: \['cycle_id'\]/.test(reopen) && /status: st\.origStatus/.test(reopen),
    "P3 다시 열기는 셈(reopenPlan)대로 — 주기를 열고 사본을 «버림» 으로 빼며 원래 항목을 되살린다", reopen.slice(0, 160));
  ok(/reopenCycle\(cycle\.id\)/.test(reopenD) && /chipBtn\('주기 다시 열기', \(\) => go\(href\(\{ reopen: 'cycle'/.test(PL), "P3 «주기 다시 열기» 도 모달에서 한 번 더 묻는다(다음 주기에서 빼 오므로)");
  ok(/if \(e\.orig\.status === 'carried_over'\) \{\s*statusCell = [^\n]*\n\s*x\?\.carried_to_id != null \? el\('a'[^\n]*'넘긴 항목 보기'\)/.test(PL) && (PL.match(/'넘긴 항목 보기'/g) || []).length === 1, "P4 «넘긴 항목 보기» 는 정말 넘김인 항목에만 선다");
  //  계획 칸의 차례 — 주기(날짜) 줄 → 집중할 것 → 한눈에(지표) → 보기 고르기 → 보기
  const rp = fnOf(PL, "renderPlan");
  const at = (re) => { const m = rp.search(re); return m < 0 ? Infinity : m; };
  const ord = [at(/class: 'aj-bar' \}, cycleNav\(/), at(/aj-pl-focus/), at(/aj-pl-sum/), at(/aj-pl-viewbar/), at(/tableView\(shown\)/)];
  ok(/shown = related\?\.only \? related\.related : items/.test(rp) &&
    ['tableView(shown)', 'peopleGroups(shown)', 'goalGroups(shown)', 'boardView(shown, cycle, !filtered)'].every(call => rp.includes(call)),
    "P5 프로젝트나 과업으로 거르면 네 가지 보기 모두 연결된 항목만 표시한다");
  ok(ord.every((v, k) => v < Infinity && (k === 0 || ord[k - 1] < v)), "P5 계획 칸 차례: 주기 줄 → 집중할 것 → 한눈에 → 보기 고르기 → 보기", ord);
  //  보드 칸에 색을 칠하지 않는다(스크럼 팀 보기와 같은 종이)
  const plCss = (read("apps/builtin/agile/ui/agile.css").match(/\.aj-pl-col[^{]*\{[^}]*\}/g) || []).join("\n");
  ok(plCss.length > 50 && !/border-top-color|border-top-width/.test(plCss), "P6 보드 칸에 윗선 색을 칠하지 않는다", plCss.match(/[^\n]*border-top[^\n]*/)?.[0]);
  //  회고 — 한 쪽(내 회고 · 곁 · 팀 회고). 팀 회고는 스크럼 팀 보기의 판, 내 회고는 «오늘 스크럼» 판의 칸
  //  원준 2026-12-11 «회고도 스크럼이랑 똑같이 팀 보기랑 내 회고 쓰기 이렇게 두 개로» — 예전 R4(가르지 않는다)를 뒤집는다
  ok(/seg\('회고 보기', \[\['team', '팀 보기'\], \['mine', '내 회고 쓰기'\]\], S\.rmode, setRMode/.test(SR), "R4 회고도 두 보기 — 팀 보기 / 내 회고 쓰기");
  const ra = fnOf(SR, "renderAll");
  ok(/\$\('#aj-retroTeam'\)\.hidden = !rteam; \$\('#aj-retroMine'\)\.hidden = rteam; \$\('#aj-retroSide'\)\.hidden = rteam;/.test(ra) && /else if \(rteam\) renderRetroTeam\(\);\n\s*else \{ ensureRetroEditor\(\); renderRetroSide\(\); \}/.test(ra), "R4 팀 보기는 팀 회고만, 쓰기는 내 회고 + 곁만 그린다", ra.slice(0, 200));
  ok(/rmode: S\.rmode/.test(SR) && /p\.rmode === 'team' \|\| p\.rmode === 'mine'/.test(SR), "R4 고른 회고 보기를 기억한다");
  const rv = fnOf(SR, "renderReview"), et = fnOf(SR, "editReviewText");
  ok(/closest\('\.aj-rv-t'\); if \(tx\) \{ editReviewText\(ctx, i, tx\); return; \}/.test(rv) && /if \(ctx\.editing\) return;/.test(rv), "S15 직전 영업일 줄의 글을 누르면 그 자리에서 고친다(고치는 중엔 다시 그리지 않는다)", rv.slice(0, 160));
  ok(/e\.key === 'Enter' && !e\.shiftKey/.test(et) && /e\.key === 'Escape'/.test(et) && /isComposing/.test(et) && /setScrumItemText\(S\.me\.id, ctx\.pd, i, v\)/.test(et), "S15 Enter · 벗어나면 저장, Esc 취소, 한글 조합 중 Enter 는 넘긴다", et.slice(0, 160));
  const rt = fnOf(SR, "renderRetroTeam"), re = fnOf(SR, "buildRetroEditor");
  ok(/class: 'wk rk', style: '--n:3'/.test(rt) && /class: 'wk-p'/.test(rt) && /class: 'card wkc'/.test(rt), "R5 팀 회고는 스크럼 팀 보기와 같은 판 — 칸 머리 줄 · 사람 띠 · 세 칸", rt.slice(0, 120));
  ok(/class: 'c-grid c3'/.test(re) && /class: 'step'/.test(re), "R6 내 회고는 «오늘 스크럼» 판과 같은 칸 — 세 칸을 가로로, 칸 머리는 동그라미 글자", re.slice(0, 120));
  // ───────── #6639 백로그 탭 · 보통 라벨 — 배선 ─────────
  const meta = fnOf(PL, "itemMeta");
  ok(/priorityPill\(x\.priority\)/.test(meta) && !/priority !== 'normal'/.test(PL), "Q4 항목 곁말의 우선순위 알약은 셈(priorityPill)대로 — 보통을 빼지 않는다", meta.match(/[^\n]*priority[^\n]*/)?.[0]);
  eq([...(SR.match(/var TABS[^\n]*/)?.[0] ?? "").matchAll(/key: '([a-z]+)', id: '[A-Za-z]+', label: '([^']+)'/g)].map((m) => [m[1], m[2]]), [["plan", "계획"], ["scrum", "스크럼"], ["retro", "회고"], ["backlog", "백로그"]],
    "BL1 탭 차례: 계획 · 스크럼 · 회고 · 백로그(백로그가 회고보다도 오른쪽)");
  ok(SR.includes("function navTab(t: string): void { location.hash = keepWorkInPlan('#/agile' + (t === 'plan' ? '' : '/' + t), P.params); }") &&
    PL.includes("return keepWorkInPlan(") && PL.includes("cur?.params);"), "BL1 #/agile 의 기본 화면은 계획 · 백로그는 #/agile/backlog · 현재 프로젝트를 유지");
  const app = fnOf(PL, "renderAgileApp"), show = fnOf(SR, "showAgile");
  ok(/const tab = tabOf\(segs\);/.test(app) && /t === 'backlog'/.test(fnOf(PL, "tabOf")) && /renderBacklog: async \(host, p\) =>/.test(app), "BL2 들머리가 backlog 탭을 고르고 백로그 그리기를 틀에 넘긴다", app.match(/const tab[^\n]*/)?.[0]);
  ok(/if \(tab === 'backlog'\) \{ await hooks\.renderBacklog\(\$\('#aj-backlogView'\), params\);/.test(show) && /if \(tab === 'plan'\) \{ await hooks\.renderPlan\(\$\('#aj-planView'\), params\);/.test(show),
    "BL2 틀이 backlog 일 때 백로그 칸에, plan 일 때 계획 칸에 그린다", show.slice(-400));
  ok(/\$\('#aj-backlogView'\)\.hidden = !backlog;/.test(ra) && /\$\('#aj-retroView'\)\.hidden = scrum \|\| own \|\| !S\.loaded;/.test(ra) && /if \(own \|\| !S\.loaded\)/.test(ra), "BL3 백로그 칸은 백로그 탭에서만 보이고 스크럼 · 회고 칸은 그때 숨는다", ra.slice(0, 200));
  ok(/setInterval\(function \(\) \{ if \(!doc\.hidden && live\(\) && \(S\.tab === 'scrum' \|\| S\.tab === 'retro'\) && !Menu\.isOpen\(\)\) refresh\(\); \}, 20000\)/.test(SR), "BL4 틀의 20초 다시 읽기는 스크럼 · 회고일 때만(계획 · 백로그는 agile.ts 가 읽는다)");
  ok(/cur\.tab === 'backlog' \? renderBacklog\(cur\.host, cur\.params\) : renderPlan\(cur\.host, cur\.params\)/.test(PL) && /cur\.tab === 'backlog' \? renderBacklog\(host, cur\.params, true\) : renderPlan\(host, cur\.params, true\)/.test(PL),
    "BL5 쓰기 뒤 다시 그리기 · 20초 조용히 다시 읽기는 지금 보는 탭(계획 또는 백로그)을 그린다");
  const rb = fnOf(PL, "renderBacklog");
  ok(/swapKids\(host, kids\)/.test(rp) && /swapKids\(host, kids\b/.test(rb) && /\.aj-md-back/.test(fnOf(PL, "swapKids")) && /keepFocus\(was, \(\) => \{ replaceKids\(host, \.\.\.kids\); writeDrafts\(host, drafts\); \}, host\)/.test(fnOf(PL, "swapKids")), "BL5 계획 · 백로그가 같은 바꿔 끼우기(적다 만 글 · 모달 스크롤 · 초점)를 쓴다");
  ok(/\/api\/ui\/record\/plan\?backlog=true/.test(rb) && /backlogStackers\(/.test(rb) && /backlogFilter\(/.test(rb) && /backlogCounts\(items, today\)/.test(rb) && /pickTargetCycle\(/.test(rb) && /backlogMove\(/.test(rb) && /backlogUseLanes\(/.test(rb) && /backlogAge\(/.test(rb) && /itemModalFor\(params, \{/.test(rb) && /itemModalFor\(params, \{/.test(rp),
    "BL6 백로그 화면은 plan_board {backlog:true} 를 읽고 셈을 모듈에서 가져다 쓰며 계획 탭과 같은 항목 모달을 연다");
  const put = fnOf(PL, "putInCycle");
  ok(/cycle_id: c\.id, \.\.\.\(x\.status === 'proposed' \? \{\} : \{ status: 'planned' \}\)/.test(put) && put.includes("label: '계획에서 보기', run: () => go(href({ c: String(c.id) }, ''))") && /putInCycle\(xs, target, btn\)/.test(rb), "BL7 주기에 넣기 — 제안은 제안인 채, 나머지는 계획으로 · 알림에 [계획에서 보기]");
  ok(!/owner/.test(put), "BL7 주기에 넣을 때 맡은 쪽은 건드리지 않는다(비어 있으면 빈 채로 계획 탭으로 간다)", put.match(/[^\n]*owner[^\n]*/)?.[0]);
  ok(/post\('\/api\/ui\/record\/plan\/items', \{ id: ch\.id, sort: ch\.sort \}\)/.test(rb) && !/priority:/.test(rb) && !/clear: \['priority'\]/.test(rb), "BL8 끌어다 놓기는 셈이 돌려준 차례(sort)만 보낸다(우선순위는 안 바꾼다)");
  ok(/if \(!changes\.length \|\| bl\.busy\) return;/.test(rb) && /catch \(err\) \{ toast\('[^']+못했어요\. ' \+ errText\(err\), true\); \}[\s\S]{0,260}await renderBacklog\(cur\.host, cur\.params\); \} finally \{ bl\.busy = false; \}/.test(rb) && /if \(bl\.busy\) \{ e\.preventDefault\(\); return; \}/.test(rb) && /bl\.drag = null;[^\n]*\n\s*swapKids\(host, kids/.test(rb),
    "BL8 고침을 보내는 동안은 또 끌거나 놓지 않고, 막히면 다시 읽으며, 다시 그릴 때 끌기 상태를 지운다");
  ok(/const here = \(\): boolean => bl\.drag != null && String\(items\.find\(\(x\) => x\.id === bl\.drag\)\?\.created_by \?\? ''\) === c\.key;/.test(rb) && /'dragover', \(e: DragEvent\) => \{\s*if \(!here\(\)\) return;\s*e\.preventDefault\(\);/.test(rb) && /if \(id == null \|\| !here\(\)\) return;/.test(rb),
    "BL8 다른 사람 칸 위에서는 놓기를 받지 않는다(dragover 를 막지 않아 브라우저가 놓을 수 없음을 보인다)");
  ok(/cur\?\.tab === 'backlog' && bl\.drag != null/.test(PL), "BL8 끌기 상태는 백로그 탭의 다시 읽기만 멈춘다(계획 탭은 그대로)");
  ok(/'aria-label': '백로그' \},\s*el\('h3', \{\}, '백로그'/.test(rp) && rp.includes("href: href({}, 'backlog') }, '백로그에서 보기'") && !/'후보'/.test(PL), "BL9 계획 탭의 «후보» 칸은 «백로그» · 머리에 [백로그에서 보기]");
  ok(/label: '백로그\(주기에 추가하지 않음\)'/.test(PL) && /el\('span', \{\}, cy \? cy\.title : '백로그'\)/.test(PL), "BL9 항목 모달의 주기 첫 칸과 머리의 주기 자리도 «백로그»");
  //  스크럼 · 회고는 메뉴에 한 줄 더하기만 — 있던 항목과 그 차례는 그대로다.
  const labels = (src) => [...src.matchAll(/label: ([^,]+?), (?:kbd|danger|disabled|run)/g)].map((m) => m[1].trim());
  eq(labels(fnOf(SR, "itemMenu")), ["it.d ? '끝냄 취소' : '끝냄 표시'", "'오늘 할 일로 넘기기'", "'내 오늘 할 일에 넣기'", "'글 복사'", "'백로그에 올리기'", "write ? '이 날 스크럼 고치기' : '내 스크럼에서 고치기'", "'이 줄 지우기'"],
    "BL10 스크럼 줄 메뉴 — 있던 항목과 차례는 그대로, «글 복사» 뒤에 «백로그에 올리기» 한 줄");
  eq(labels(fnOf(SR, "retroItemMenu")), ["it.d ? '지킴 취소' : '지켰음 표시'", "'이번 회고 Try로 이어 가기'", "'이번 회고 Problem에 옮겨 적기'", "'글 복사'", "'백로그에 올리기'"],
    "BL10 회고 줄 메뉴 — 있던 항목과 차례는 그대로, 끝에 «백로그에 올리기» 한 줄");
  ok(/if \(sec === 'problem' \|\| sec === 'tries'\) out\.push\(\{ label: '백로그에 올리기'/.test(fnOf(SR, "retroItemMenu")), "BL10 회고는 Problem · Try 줄에만");
  const up = fnOf(SR, "raiseToBacklog");
  ok(/post\('\/api\/ui\/record\/plan\/items', \{ statement: statement, owner: \{ none: true \}, detail_md: from \}\)/.test(up) && !/cycle_id/.test(up) && !/S\.me/.test(up) && /toast\('백로그에 올렸습니다', '백로그에서 보기', function \(\) \{ navTab\('backlog'\); \}\)/.test(up),
    "BL11 «백로그에 올리기» 는 주기 없는 계획 항목을 맡은 쪽 없이 적고(쌓은 사람 = 누른 사람 · 서버가 적는다) 알림에 [백로그에서 보기]", up.slice(0, 240));
  const blCss = read("apps/builtin/agile/ui/agile.css");
  ok(/\.aj-page #aj-backlogView \{/.test(blCss) && /\.aj-bl-pickbar/.test(blCss) && /\.aj-bl-card/.test(blCss) && /\.aj-bl-lane \{/.test(blCss) && /\.aj-bl-lanel > \.aj-bl-card \{ flex: 0 0 262px; width: 262px;/.test(blCss) && /\.aj-bl-lane \{ display: grid; grid-template-columns: 228px minmax\(0, 1fr\);/.test(blCss),
    "BL12 백로그의 새 부품은 aj-bl-* 이름으로 agile.css 에 있다(사람별 줄: 머리 228px · 카드 262px 고정)");
  ok(!/\.aj-bl-(group|groups|gh|rows|row|grip|body|drophint|add|none)\b/.test(blCss), "BL12 더는 안 쓰는 우선순위 묶음의 규칙(aj-bl-group · gh · rows · row · grip …)은 지웠다", blCss.match(/[^\n]*\.aj-bl-(group|groups|gh|rows|row|grip|body|drophint|add|none)\b[^\n]*/)?.[0]);
  // ───────── #6639 고친 안(2026-12-21) — 쌓은 사람별 칸 · 한눈에 보기 스위치 · 서랍 ─────────
  ok(!/backlogGroups|backlogOwners|NO_OWNER|맡은 쪽으로 거르기|맡은 쪽 모두|aj-bl-group|aj-bl-grip|aj-bl-row\b/.test(PL), "BL13 우선순위 묶음과 맡은 쪽 거르기는 화면에서 뺐다", PL.match(/[^\n]*(backlogGroups|backlogOwners|NO_OWNER|맡은 쪽으로 거르기|aj-bl-group|aj-bl-grip)[^\n]*/)?.[0]?.slice(0, 160));
  ok(/class: 'aj-bl-filters' \}, trackHost, q, unfilter\)/.test(rb), "BL13 거르기는 구분과 글 찾기만 남는다", rb.match(/[^\n]*aj-bl-filters[^\n]*/)?.[0]?.slice(0, 200));
  ok(/class: 'aj-switch aj-bl-sumsw', role: 'switch', 'aria-checked': String\(sumOn\)/.test(rb) && /'한눈에 보기'\)/.test(rb) && /class: 'aj-tools' \}, sumSw, pickTarget\)/.test(rb), "BL14 막대 오른쪽(넣을 주기 왼쪽)에 «한눈에 보기» 스위치(role=switch)");
  ok(/let sumOn = false;/.test(rb) && /sumOn = localStorage\.getItem\(sumKey\) === '1'/.test(rb) && /const sumKey = backlogSumKey\(meId\);/.test(rb) && /localStorage\.setItem\(sumKey, '1'\); else localStorage\.removeItem\(sumKey\)/.test(rb) && /kids\.push\(bar, sumOn \? sumSec : null, boardEl, strip\)/.test(rb) && /if \(sumOn\) bar\.after\(sumSec\); else sumSec\.remove\(\);/.test(rb),
    "BL14 한눈에 판은 기본 숨김 — 켜면 칸들 위에 나오고, 켠 것은 사람마다(localStorage) 기억한다");
  const sumSrc = rb.slice(rb.indexOf("const sumSec"), rb.indexOf("const sumKey"));
  eq([...sumSrc.matchAll(/kpi\(`\$\{n\.([a-z]+)\}개`, '([^']+)'/g)].map((m) => [m[1], m[2]]), [["total", "백로그"], ["hot", "긴급과 높음"], ["unprioritized", "우선순위를 안 정한 일"], ["proposed", "받을 제안"], ["old", "2주 넘게 쌓인 일"]],
    "BL15 한눈에 판의 다섯 수 — «맡은 쪽 없는 일» 대신 «2주 넘게 쌓인 일»");
  ok(/class: 'aj-card aj-pl-boardc aj-bl-board'/.test(rb) && /class: 'aj-pl-board', style: `--n:\$\{cols\.length\}`/.test(rb) && /class: 'aj-pl-col aj-bl-col'/.test(rb) && /head\(c, 'aj-pl-colh aj-bl-colh'\)/.test(rb) && /class: 'aj-pl-list aj-bl-list'/.test(rb) && /class: `aj-pl-card aj-bl-card aj-s-\$\{x\.status\}/.test(rb),
    "BL16 칸은 계획 보드의 부품(aj-pl-board · aj-pl-col · aj-pl-colh · aj-pl-list · aj-pl-card)을 그대로 쓴다");
  ok(/class: 'aj-card aj-bl-lanes'/.test(rb) && /class: 'aj-bl-lane', role: 'group'/.test(rb) && /head\(c, 'aj-bl-laneh'\)/.test(rb) && /class: 'aj-bl-lanel' \}, c\.me \? quickAdd\(null, touchText\('적고 \[완료\]를 누르세요', '적고 Enter를 누르세요'\), STACK_ONLY, 'aj-bl-addme', moreNew\) : null, c\.items\.map\(card\)\)/.test(rb) && /lanesNow \? lanes\(cols\) : board\(cols\)/.test(rb),
    "BL17 사람이 많으면 사람마다 한 줄(aj-bl-lanes · lane · laneh · lanel) — 내 줄 맨 앞에 한 줄 더하기");
  ok(/c\.items\.map\(card\), c\.me \? quickAdd\(null, touchText\('백로그에 추가할 일을 적고 \[완료\]를 누르세요', '백로그에 추가할 일을 적고 Enter를 누르세요'\), STACK_ONLY, 'aj-bl-addme', moreNew\) : null\)/.test(rb) && /const STACK_ONLY[^\n]*= \{ owner: \{ none: true \} \};/.test(PL), "BL18 한 줄 더하기는 내 칸 맨 아래에만 — 맡은 쪽 · 우선순위 없이 주기 없는 항목으로 적는다");
  ok(/c\.me \? el\('em', \{ class: 'aj-bl-me' \}, '나'\) : c\.who\.agent \? el\('em', \{ class: 'aj-bl-me aj-bl-agent' \}, '에이전트'\) : null/.test(rb) && /class: 'aj-bl-n' \}, `\$\{c\.items\.length\}개`/.test(rb) && /stackerFace\(c\.who\), el\('b', \{\}, c\.who\.name\)/.test(rb),
    "BL19 칸 머리: 얼굴 · 이름 · «나» 또는 «에이전트» 꼬리표 · 개수");
  const cardSrc = rb.slice(rb.indexOf("const card = "), rb.indexOf("const head = "));
  ok(/pr \? pill\(pr\.label, pr\.tone\) : null,\s*x\.track === 'fundamental' \? pill\(TRACK_LABEL\.fundamental, 'violet'\) : null,\s*x\.status === 'proposed' \? pill\(ITEM_STATUS_LABEL\.proposed, 'watch'\) : null,\s*x\.due_on \? el\('span', \{ class: 'aj-pl-due' \}, `\$\{mmdd\(x\.due_on\)\} 까지`\) : null,\s*age \? el\('span', \{ class: `aj-bl-age\$\{age\.old \? ' aj-old' : ''\}`/.test(cardSrc),
    "BL20 카드 곁말 차례: 우선순위 알약 · 펀더멘탈 · 제안 · 기한 «MM/DD 까지» · 쌓은 날(2주 넘으면 aj-old)");
  ok(!/who\(|withChip\(|x\.owner|x\.with/.test(cardSrc) && /class: 'aj-mini aj-bl-put'[^\n]*icon\('plus'\), '넣기'\)/.test(cardSrc) && /class: 'aj-bl-ck'/.test(cardSrc) && /href: href\(\{ i: String\(x\.id\) \}\)/.test(cardSrc), "BL20 카드에 맡은 사람 · 함께 하는 쪽은 그리지 않는다 · 고르기 칸 · 서랍 링크 · [넣기]");
  const dr = fnOf(PL, "mountEd");
  ok(/const inBacklog = e\.orig\.cycle === '';/.test(dr) && /if \(inBacklog\) \{[\s\S]{0,700}ownerCell = cell\('쌓은 사람'/.test(dr) && /\} else \{\s*const ownerSel = select\(/.test(dr) && /ownerCell = cell\('맡은 사람', ownerSel/.test(dr),
    "BL21 항목 모달 — 주기가 없는 항목일 때만 «맡은 사람» · «함께 하는 사람» 대신 «쌓은 사람»");
  ok(/`\$\{mmdd\(on\)\}에 적음`/.test(dr) && /'맡을 사람은 주기에 추가한 뒤 계획 탭에서 정해요\.'/.test(dr) && /stackerOf\(x \? x\.created_by :/.test(dr), "BL21 «쌓은 사람» 칸: 얼굴 · 이름 · «MM/DD에 적음» · 도움말");
  ok(/const putB = x && inBacklog && live\s*\? \(target \? chipBtn\(`\$\{target\.title\} 주기에 추가`, \(\) => \{ void putIn\(target\); \}/.test(dr) && /class: 'aj-md-fr' \}, note, chipBtn\('취소', \(\) => tryClose\(\)\), putB, againB, saveB\)/.test(dr),
    "BL22 백로그 항목 모달의 아래 줄 — [취소] [«주기»에 추가] [저장]([넣기] 는 그대로 [저장] 곁의 둘째 단추)");
  ok(/sendDraft\(e, \(base\) => putInBody\(e\.orig, base, c\.id\)\)/.test(dr), "BL22 [«주기»에 추가] 는 고친 것이 있으면 함께 보낸다(셈 putInBody · 쓰기 한 번)");
  ok(/if \(mine !== blSeq\) return;\n\s*lastBlSig = sig;/.test(rb) && (rb.match(/lastBlSig = sig;/g) || []).length === 1, "BL25 읽은 서명은 그린 판만 남긴다(뒤 판에 밀려 못 그린 판이 남기면 조용한 다시 읽기가 건너뛴다)");
  ok(/if \(tab !== 'backlog'\) \{ blWatch\?\.disconnect\(\); blWatch = null; \}/.test(app) && /blWatch\?\.disconnect\(\);\s*blWatch = null;\s*if \(onResize\)/.test(rb), "BL26 폭 지켜보기(ResizeObserver)는 다시 그릴 때와 백로그를 떠날 때 놓는다");
  // ───────── #6639 항목 모달 — 서랍 → 가운데 모달 · 고치고 저장(배선) ─────────
  const mdCss = read("apps/builtin/agile/ui/agile.css");
  const mp = fnOf(PL, "modalPanel"), mb = fnOf(PL, "modalBack"), imf = fnOf(PL, "itemModalFor"), sd = fnOf(PL, "sendDraft"), sk = fnOf(PL, "swapKids");
  ok(!/aj-pl-(drawer|back|dh|db|df|ds|dsub|title-in|stline|acts|withbox)\b/.test(PL + mdCss) && !/function (drawer|itemDrawer|cycleDrawer|copyDrawer|closeDrawer|reopenDrawer)\b/.test(PL), "MD1 오른쪽 서랍과 그 규칙(aj-pl-drawer · back · dh · db · df · ds …)은 지웠다",
    (PL + mdCss).match(/[^\n]*aj-pl-(drawer|back|dh|db|df|ds|dsub|title-in|stline|acts|withbox)\b[^\n]*/)?.[0]?.slice(0, 160));
  ok(/class: `aj-md\$\{o\.small \? ' aj-md-sm' : ''\}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1'/.test(mp), "MD2 모달의 판은 role=dialog · aria-modal · 이름이 있다");
  ok(/if \(e\.key === 'Escape'\) \{ e\.stopPropagation\(\); e\.preventDefault\(\); onClose\(\); \}/.test(mp) && /e\.key === 'Enter' && \(e\.ctrlKey \|\| e\.metaKey\) && o\.submit/.test(mp) && /e\.key === 'Tab'\) trapTab\(panel, e\)/.test(mp), "MD2 Esc 는 닫기 · Ctrl/⌘+Enter 는 저장 · Tab 은 판 안에 가둔다");
  ok(/if \(e\.shiftKey && \(at === first \|\| at === panel\)\) \{ e\.preventDefault\(\); last\.focus\(\); \}\s*else if \(!e\.shiftKey && at === last\) \{ e\.preventDefault\(\); first\.focus\(\); \}/.test(fnOf(PL, "trapTab")), "MD2 초점은 끝에서 처음으로, 처음에서 끝으로 돈다");
  ok(/onmousedown: \(e: MouseEvent\) => \{ downOnBack = e\.target === e\.currentTarget; \}/.test(mb) && /const hit = downOnBack && e\.target === e\.currentTarget;/.test(mb), "MD3 바깥 누르기는 뒤에서 누르기 시작해 뒤에서 뗀 것만(글을 끌어 고르다 벗어난 것은 닫지 않는다)");
  eq(["cycleModal", "copyModal", "closeModal", "reopenModal"].map((n) => [n, (fnOf(PL, n).match(/modal\([^\n]*|\{ small: true/g) || []).length > 0 && /small: true/.test(fnOf(PL, n)) && !/window\.|drawer\(/.test(fnOf(PL, n))]),
    [["cycleModal", true], ["copyModal", true], ["closeModal", true], ["reopenModal", true]], "MD4 새 주기 · 지난 계획 복사 · 주기 닫기 · 다시 열기도 같은 틀(짧은 것 · small)");
  ok(/\.aj-md \{[^}]*width: min\(760px, 100%\); max-height: min\(88vh, 100%\);/.test(mdCss) && /\.aj-md\.aj-md-sm \{ width: min\(560px, 100%\);/.test(mdCss) && /\.aj-md-b \{ flex: 1; min-height: 0; overflow: auto;/.test(mdCss) && /\.aj-md-back \{ position: fixed; inset: 0;[^}]*background: color-mix\(in srgb, black \d+%, transparent\)/.test(mdCss),
    "MD5 가운데 · 너비 760px(짧은 것 560px) · 높이는 화면의 88%까지 · 몸통만 스크롤 · 뒤는 어둡게");
  const narrow = mdCss.slice(mdCss.indexOf("/* 좁은 화면 — 모달은 화면을 꽉 채운 시트 */"));
  ok(/@container aj \(max-width: 640px\) \{(?:(?!\n\})[\s\S])*좁은 화면 — 모달은 화면을 꽉 채운 시트/.test(mdCss) && /\.aj-md-back \{ padding: 0; align-items: stretch; \}\s*\.aj-page \.aj-md, \.aj-page \.aj-md\.aj-md-sm \{ width: 100%; max-height: none;/.test(narrow), "MD5 좁은 화면(640px 이하)은 화면을 꽉 채운 시트");
  ok(/const want = wantKey\(params\);[\s\S]{0,120}const mine = \+\+edSeq;\s*if \(ed && ed\.key !== want\)/.test(imf) && (imf.match(/\+\+edSeq/g) || []).length === 1 && /params\.get\('i'\) \? `i:\$\{Number\(params\.get\('i'\)\)\}` : params\.get\('new'\) === 'item' \? 'new' : ''/.test(PL) && /const closedHref = \(\): string => href\(\{ i: null, new: null/.test(PL), "MD6 주소가 정본 — ?i= 는 그대로, 만들기는 ?new=item(뒤로 가기로 닫힌다) · 부를 때마다 판 번호를 올려 뒤늦게 끝난 앞 판이 모달을 차지하지 못한다");
  ok(/if \(ed && ed\.key !== want\) \{\s*const v = closeVerdict\(edChanges\(ed\)\.length, ed\.saving\);\s*if \(v !== 'close'\) \{[\s\S]{0,200}if \(v === 'ask'\) ed\.ask = \{ kind: 'close', then: null, away: true \};[\s\S]{0,80}return ed\.el;/.test(imf),
    "MD7 고친 채 주소가 떠나면(뒤로 가기 · 다른 항목 · 다른 화면) 모달이 그대로 서서 확인 창으로 묻는다(셈 closeVerdict)");
  ok(/if \(ed && ed\.key === want\) \{\s*ed\.ctx = ctx; ed\.hash = location\.hash;/.test(imf), "MD7 같은 항목이 열려 있으면 담아 둔 것을 다시 쓴다(다시 그려도 적던 글이 남는다)");
  ok(/if \(!ed \|\| ed\.key === wantKey\(params\) \|\| ed\.ask\?\.away \|\| closeVerdict\(edChanges\(ed\)\.length, ed\.saving\) !== 'ask'\) return;\s*ed\.ask = \{ kind: 'close', then: null, away: true \};/.test(fnOf(PL, "askIfAway")) && /const mine = \+\+planSeq;\s*if \(!quiet\) askIfAway\(params\);/.test(rp) && /const mine = \+\+blSeq;\s*if \(!quiet\) askIfAway\(params\);/.test(rb),
    "MD7 주소가 떠나면 그 화면을 읽기 전에 바로 묻는다(읽는 동안 말없이 서 있지 않는다)");
  ok(/if \(ed && ed\.key === want && !ed\.el\.getClientRects\(\)\.length && closeVerdict\(edChanges\(ed\)\.length, ed\.saving\) === 'close'\) ed = null;\s*if \(ed && ed\.key === want\) \{/.test(imf), "MD7 화면에 없던 사이(다른 탭 · 다른 화면) 고친 것이 없으면 담아 둔 것을 버리고 새로 읽는다(낡은 값으로 열지 않는다)");
  ok(/const tryClose = \(then\?: string \| null\): void => \{\s*const v = closeVerdict\(edChanges\(e\)\.length, e\.saving\);\s*if \(v === 'wait'\) return;\s*if \(v === 'ask'\) \{ e\.ask = \{ kind: 'close', then: then \?\? null, away: !!e\.ask\?\.away \}; e\.paint\(\); return; \}\s*leave\(then\);/.test(dr) && /const leave = \(then\?: string \| null\): void => depart\(then \?\? closedHref\(\)\);/.test(dr),
    "MD8 ✕ · Esc · 바깥 누르기 · 취소 · 앞뒤 항목은 한 길(tryClose) — 고친 게 있으면 확인 창으로 묻고 없으면 닫는다");
  const ad = fnOf(PL, "askDialog");
  ok(/class: 'aj-md-ask', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'aj-md-ask-t', 'aria-describedby': 'aj-md-ask-d'/.test(ad) && /el\('h3', \{ id: 'aj-md-ask-t' \}, spec\.title\), el\('p', \{ id: 'aj-md-ask-d' \}, spec\.text\)/.test(ad) && /askEl = e\.ask \? askDialog\(askSpec\(e\.ask\.kind, !!back\), answer\) : null;/.test(dr),
    "CF1 묻는 것은 모달 위의 작은 확인 창(role=alertdialog · 제목과 본문이 이름) — 무엇을 보일지는 셈(askSpec)이 정한다");
  ok(!/저장하지 않은 고침|저장하고 닫기|버리고 닫기|계속 고치기|band\('watch'/.test(PL) && !/e\.ask\?\.kind === '(close|remove)' \? band\(/.test(dr) && !/\bconfirm\(/.test(PL), "CF2 묻는 띠(«저장하지 않은 고침이 있어요» [저장하고 닫기] [버리고 닫기] [계속 고치기])는 없앴다 · window.confirm 은 쓰지 않는다");
  ok(/if \(e\.key === 'Escape'\) \{ e\.stopPropagation\(\); e\.preventDefault\(\); on\('cancel'\); \}/.test(ad) && /return modalBack\(panel, \(\) => on\('cancel'\), 'aj-md-askback'\);/.test(ad) && /function modalBack\(panel: HTMLElement, onClose: \(\) => void, cls = 'aj-md-back'\)/.test(PL),
    "CF3 확인 창의 Esc · 바깥 누르기는 «취소»(창만 닫는다)");
  ok(/e\.key === 'Enter' && \(e\.ctrlKey \|\| e\.metaKey\)\) \{ e\.preventDefault\(\); if \(spec\.submit\) on\(spec\.submit\); \}/.test(ad) && /else if \(e\.key === 'Tab'\) trapTab\(panel, e\);/.test(ad), "CF4 확인 창의 Ctrl/⌘+Enter 는 저장(셈이 정한 단추) · Tab 은 이 창 안에서만 돈다");
  ok(/if \(b\.key === spec\.focus\) n\.setAttribute\('data-aj-focus', '1'\);/.test(ad) && /if \(askEl\) \{ e\.el\.append\(askEl\); focusAsk\(\); \}/.test(dr) && /panel\.inert = !!askEl;/.test(dr) && /askEl\?\.querySelector\('\[data-aj-focus\]'\)/.test(dr),
    "CF5 창이 열리면 초점을 셈이 정한 단추([저장] · 삭제 물음은 [취소])에 두고, 그동안 뒤의 모달은 못 만진다(inert)");
  ok(/if \(!e\.ask \|\| e\.saving \|\| removing\) return;\s*if \(key === 'save'\) void saveAndClose\(\);\s*else if \(key === 'discard'\) goOn\(e\.ask\);\s*else if \(key === 'remove'\) void remove\(\);\s*else keepEditing\(\);/.test(dr),
    "CF6 세 갈래 — 저장 = 저장하고 가려던 곳으로 · 저장 안 함 = 고친 것을 버리고 가려던 곳으로 · 취소 = 창만 닫고 계속 고친다(보내는 중에는 받지 않는다)");
  ok(/const a = e\.ask;\s*if \(await sendDraft\(e\)\) \{ toast\('저장했어요'\); goOn\(a\); return; \}\s*keepEditing\(\);/.test(dr) && /const a = e\.ask;\s*e\.ask = null;\s*e\.paint\(\);\s*if \(a\?\.away && location\.hash !== e\.hash\) go\(e\.hash\);/.test(dr),
    "CF7 확인 창의 [저장] 이 막히면 창만 닫고 고친 것을 그대로 둔다 · [취소] 는 주소가 떠나 있었으면 이 항목의 주소로 되돌린다");
  ok(/else \(e\.noTitle \? statement : askFrom\?\.isConnected \? askFrom : panel\)\.focus\(\{ preventScroll: true \}\);/.test(dr) && /if \(!askKind\) askFrom = act && panel\.contains\(act\) \? act : null;/.test(dr) && /if \(askEl\) for \(const b of Array\.from\(askEl\.querySelectorAll\('button'\)\)\) b\.disabled = e\.saving \|\| removing;/.test(dr),
    "CF8 창이 닫히면 초점은 있던 자리로(제목이 비어 막혔으면 제목 칸으로) · 보내는 동안은 창의 단추를 잠근다");
  ok(/\.aj-md-askback \{ position: absolute; inset: 0;[^}]*align-items: center; justify-content: center;[^}]*background: color-mix\(in srgb, black \d+%, transparent\)/.test(mdCss) && /\.aj-md-ask \{ width: min\(380px, 100%\);/.test(mdCss) && !/\.aj-md-ask(back)?\b/.test(narrow),
    "CF9 확인 창은 가운데 · 너비 380px(360~400px) · 뒤는 한 겹 더 어둡게 · 좁은 화면에서도 시트가 아니라 작은 창");
  ok(!/\bpost\([^\n]*\{ id(?:: x\.id)?, (?:statement|detail_md|owner|with|priority|due_on|track|goal_id|measure_id|clear)\b/.test(dr) && !/addEventListener\('change', \(\) => \{[^\n]*post\(/.test(dr) && !/flush\b/.test(PL),
    "MD9 칸을 고칠 때마다 보내지 않는다(초점을 잃을 때 저장 · 닫을 때 몰래 저장하던 길도 없다)", dr.match(/[^\n]*\bpost\([^\n]*\{ id[^\n]*/)?.[0]?.slice(0, 200));
  ok(/const body = extra \? extra\(base\) : e\.x \? draftBody\(e\.orig, base\) : newItemBody\(base\);/.test(sd) && /await post\(ITEM_URL, e\.x \? \{ id: e\.x\.id, \.\.\.body \} : body\);\s*e\.orig = base;/.test(sd) && (sd.match(/\bpost\(/g) || []).length === 1,
    "MD9 [저장] 은 바뀐 칸만 담은 body(draftBody) 하나를 쓰기 한 번으로 보낸다(만들기는 newItemBody)");
  ok(/catch \(err\) \{ e\.err = `저장하지 못했어요\. \$\{errText\(err\)\}`; return false; \}/.test(sd) && !/e\.now = /.test(sd) && /e\.err \? band\('bad', e\.err,/.test(dr), "MD10 저장이 막히면 고친 것을 그대로 둔 채 까닭을 띠로 보인다");
  ok(!/e\.ask\?\.kind === 'close'\) \{ await saveAndClose/.test(dr) && /const goOn = \(a: Ed\['ask'\]\): void => depart\(askDest\(a, location\.hash, closedHref\(\)\)\);/.test(dr) && /if \(ed === e\) ed = null;\s*if \(!wantKey\(new URLSearchParams\(to\.split\('\?'\)\[1\] \?\? ''\)\)\) e\.el\.hidden = true;\s*goOr\(to\);/.test(dr) && /\.aj-md-back\[hidden\] \{ display: none; \}/.test(mdCss) && /const goOr = \(hash: string\): void => \{ if \(location\.hash === hash\) redraw\(\); else go\(hash\); \};/.test(PL),
    "MD8 답한 뒤에는 가려던 곳으로(셈 askDest · 이미 그 주소면 다시 그린다) · 닫을 때는 뒤 화면을 읽기 전에 바로 걷는다");
  ok(/if \(!edChanges\(e\)\.length \|\| !\(await sendDraft\(e\)\)\) return;\s*toast\('저장했어요'\);\s*await reloadEd\(e\);\s*redraw\(\);/.test(dr), "MD10 저장 뒤 알림 «저장했어요» · 서버 값으로 다시 짓고 뒤의 보드도 다시 그린다");
  ok(/note\.textContent = x && n \? `고친 곳 \$\{n\}` : '';/.test(dr) && /saveB\.disabled = e\.saving \|\| \(!!x && !n\);/.test(dr) && /submit: \(\) => \{ if \(!saveB\.disabled\) void save\(\); \}/.test(dr),
    "MD11 아래 줄 — 고친 것이 없으면 [저장] 이 흐리고, 있으면 «고친 곳 N» · Ctrl/⌘+Enter 로 저장");
  ok(!/blocked/.test(dr) && /if \(putB\) putB\.disabled = e\.saving;\s*if \(againB\) againB\.disabled = e\.saving;/.test(dr) && /if \(draftProblem\(e\.now\)\) \{\s*e\.noTitle = true; e\.paint\(\);\s*\(e\.el\.querySelector\('\.aj-md-title'\) as HTMLElement \| null\)\?\.focus\(\);\s*return false;\s*\}/.test(sd),
    "TT1 제목을 비운 채 저장하면(단추는 눌린다) 보내지 않고 제목 칸에 초점을 둔다");
  ok(/titleErr\.textContent = e\.noTitle \? draftProblem\(e\.now\) \?\? '' : '';\s*titleErr\.hidden = !e\.noTitle;\s*if \(e\.noTitle\) statement\.setAttribute\('aria-invalid', 'true'\); else statement\.removeAttribute\('aria-invalid'\);/.test(dr) && /const titleErr = el\('span', \{ class: 'aj-md-err', id: 'aj-md-title-err', role: 'alert' \}\)/.test(dr) && /if \(e\.noTitle && !draftProblem\(e\.now\)\) e\.noTitle = false;/.test(dr) && !/e\.err = problem/.test(sd),
    "TT2 그 까닭(«제목을 적어 주세요» · 셈 draftProblem)은 띠가 아니라 제목 칸 아래에 보이고, 글을 적으면 사라진다");
  ok(/class: 'aj-pl-in aj-md-title', rows: '1', 'data-fit': '1', 'aria-label': '제목', 'aria-describedby': 'aj-md-title-err', placeholder: '제목을 적어요', \.\.\.\(x \? \{\} : \{ 'data-aj-focus': '1' \}\)/.test(dr),
    "TT3 제목 칸 — 다른 칸과 같은 테두리 있는 글 칸(aj-pl-in) · 빈 칸 안내 «제목을 적어요» · 새 항목은 열리자마자 초점");
  ok(/\.aj-pl-in\.aj-md-title \{[^}]*font-size: 17px; font-weight: 700;[^}]*resize: none; overflow: hidden; \}/.test(mdCss) && !/\.aj-md-title \{[^}]*border: 0;/.test(mdCss) && /\.aj-md-title\[aria-invalid=true\] \{ border-color: var\(--red\); \}/.test(mdCss) && /\.aj-md-err \{[^}]*color: var\(--red\); \}/.test(mdCss) && /fitText\(statement\); e\.paint\(\);/.test(dr),
    "TT4 제목 글자는 다른 칸보다 조금 크고 굵게(17px · 700) · 테두리 없는 큰 글씨는 없앴다 · 긴 제목은 줄이 바뀌며 늘어난다 · 빈 채 저장하면 빨간 테두리");
  const tick = PL.slice(PL.indexOf("const tick = (): void => {"), PL.indexOf("setInterval(tick, 20_000)"));
  ok(/if \(ed && ed\.el\.isConnected && !document\.hidden && ed\.el\.getClientRects\(\)\.length\) \{ void checkStale\(ed\); return; \}/.test(tick) && /host\.querySelector\('\.aj-md-back, details\[open\]'\)/.test(fnOf(PL, "planIdle")),
    "MD12 20초 다시 읽기는 열린 모달의 칸을 건드리지 않는다(항목 모달은 그 항목이 바뀌었는지만 본다)");
  const cs = fnOf(PL, "checkStale"), rl = fnOf(PL, "reloadEd");
  ok(/if \(itemStale\(e\.x\.updated_at, got\.updated_at\)\) \{ e\.stale = got; e\.paint\(\); \}/.test(cs) && !/mountEd|e\.now|e\.orig/.test(cs) && /'다른 사람이 이 항목을 고쳤어요'/.test(dr) && /chipBtn\('새로 불러오기', \(\) => \{ void reloadEd\(e, e\.stale\); \}/.test(dr) && /if \(e\.adopt\) \{ e\.adopt = false; e\.x\.updated_at = got\.updated_at; return; \}/.test(cs),
    "MD12 그사이 서버의 항목이 바뀌었으면 «다른 사람이 이 항목을 고쳤어요 [새로 불러오기]» 띠만 보인다");
  ok(/e\.now = rebaseDraft\(e\.orig, e\.now, fd\);\s*e\.orig = fd; e\.x = got; e\.stale = null; e\.adopt = false;\s*mountEd\(e\);/.test(rl), "MD12 새로 불러와도 내가 고친 칸은 그대로 둔다(셈 rebaseDraft)");
  //  배치 — 제목 → 속성 줄(맡은 사람 · 우선순위 · 상태 · 기한 · 주기 · 구분) → 자세한 내용 → 더 보기
  const propsSrc = dr.slice(dr.indexOf("const props = el("), dr.indexOf("const goalOpts = ["));
  eq([...propsSrc.matchAll(/^\s*(ownerCell|statusCell|dueCell|field\('([^']+)')/gm)].map((m) => m[2] ?? m[1]), ["ownerCell", "우선순위", "statusCell", "dueCell", "주기", "구분"], "MD13 속성 줄의 차례 — 맡은 사람(함께 하는 사람 칩을 같은 칸에서) · 우선순위 · 상태 · 기한 · 주기 · 구분");
  ok(/class: 'aj-md-s aj-md-top' \}, el\('label', \{ class: 'aj-pl-field' \}, el\('span', \{ class: 'aj-pl-fl' \}, '제목'\), statement, titleErr\)\),\s*el\('div', \{ class: 'aj-md-s' \}, props\),\s*el\('div', \{ class: 'aj-md-s' \}, el\('label', \{ class: 'aj-pl-field' \}, el\('span', \{ class: 'aj-pl-fl' \}, '자세한 내용'\), detail\)\),\s*el\('div', \{ class: 'aj-md-s aj-md-mores' \}, moreBtn, moreBody\)/.test(dr),
    "MD13 몸통의 차례 — 제목(다른 칸처럼 위에 이름표 «제목») → 속성 줄 → 자세한 내용 → 더 보기");
  ok(/class: 'aj-pl-in aj-md-detail', rows: '8', 'data-fit': '1'/.test(dr) && /\.aj-md-detail \{[^}]*white-space: pre-wrap;/.test(mdCss) && /ta\.style\.height = `\$\{ta\.scrollHeight \+ \(ta\.offsetHeight - ta\.clientHeight\)\}px`;/.test(fnOf(PL, "fitText")), "MD13 자세한 내용 — 처음 8줄 높이 · 글에 맞춰 늘어남 · 줄바꿈 그대로");
  ok(/more: x \? itemHasMore\(x\) : false/.test(imf) && /moreBody\.hidden = !e\.more;/.test(dr) && /'aria-expanded': String\(e\.more\)/.test(dr) && /const moreKids: unknown\[\] = \[el\('div', \{ class: 'aj-md-s aj-pl-grid2' \}, field\('이어진 목적', goalSel\), measureSel \? field\('움직이려는 지표', measureSel\) : null\)\];/.test(dr) && /moreKids\.push\([^\n]*'실행'/.test(dr) && /moreKids\.push\([^\n]*'스크럼에 적힌 줄'/.test(dr) && /const moreBody = el\('div', \{ class: 'aj-md-moreb', id: 'aj-md-more' \}, \.\.\.moreKids\)/.test(dr),
    "MD14 [더 보기] 에 목적 · 지표 · 실행 · 스크럼 줄 · 몇 주기째를 접는다 — 하나라도 값이 있으면 펼친 채 연다(셈 itemHasMore)");
  ok(/const link = \(body: Record<string, unknown>, done: string\): void => \{ void post\(`\$\{ITEM_URL\}\/\$\{id\}\/links`, body\)\.then\(\(\) => \{ toast\(done\); void reloadEd\(e\); \}/.test(dr), "MD14 실행 잇기 · 떼기는 저장과 따로 바로 보낸다(고치던 칸은 그대로)");
  ok(/const step = \(dir: 'prev' \| 'next'\): void => \{ const to = stepItems\(e\.ctx\.order\(\), id\)\[dir\]; if \(to != null\) tryClose\(href\(\{ i: String\(to\), new: null \}\)\); \};/.test(dr) && /order: \(\) => planOrder\(view, shown, filtered \? \[\] : backlog\)/.test(rp) && /order: \(\) => shownOrder/.test(rb) && /shownOrder = cols\.flatMap\(\(c\) => c\.items\.map\(\(x\) => x\.id\)\);/.test(rb),
    "MD15 [앞 항목] [다음 항목] 은 지금 화면에 보이는 차례(보기 방식 · 거르기 포함)로 넘긴다(셈 stepItems · planOrder)");
  ok(/const delB = canRemove \? chipBtn\('삭제', \(\) => \{ closeMenu\(\); e\.ask = \{ kind: 'remove', then: null, away: false \}; e\.paint\(\); \}, 'aj-md-del'\) : null;/.test(dr) && /class: 'aj-md-foot' \}, delB, menuBtn \? el\('span', \{ class: 'aj-md-menuw' \}, menuBtn, menu\) : null,/.test(dr) && /\.aj-chip\.aj-md-del \{[^}]*border-color: transparent; background: transparent; color: var\(--red\); \}/.test(mdCss),
    "MD16 [삭제] 는 [⋯] 밖 아래 줄 왼쪽에(조용한 빨간 글씨) · 누르면 확인 창으로 한 번 더 묻는다");
  ok((dr.match(/지우기/g) || []).length === (dr.match(/기한 지우기/g) || []).length && !/지웠어요|지우지 못했습니다|지울까요|aj-md-mi aj-danger/.test(PL) && !/\.aj-md-mi\.aj-danger|\.aj-md-band\.aj-t-watch|aj-md-quiet/.test(mdCss), "MD16 «지우기» 라는 말과 [⋯] 안의 그 줄 · 묻는 띠의 규칙은 없앴다(«기한 지우기» 는 칸을 비우는 것이라 그대로)");
  ok(/try \{ await post\(ITEM_URL, removeItemBody\(id\)\); \}/.test(dr) && /const canRemove = !!x && e\.orig\.status !== 'carried_over';/.test(dr) && /const back = x && canRemove \? restoreItemBody\(x as PlanItem, closedCycle\) : null;/.test(dr) && /if \(!x \|\| id == null \|\| removing\) return;\s*removing = true; e\.paint\(\);/.test(dr) && /toast\('삭제했어요\.', back \? \{ ms: 10000, action: \{ label: '되돌리기', run: \(\) => \{ void post\(ITEM_URL, back\)/.test(dr) && /e\.err = `삭제하지 못했어요\. \$\{errText\(err\)\}`/.test(dr),
    "MD16 삭제는 셈(removeItemBody)대로 보내고 알림 «삭제했어요 [되돌리기]» 로 제자리에(넘긴 항목은 삭제를 내지 않는다 · 되돌릴 길이 없으면 [되돌리기] 도 없다)");
  ok(/const menu = canCarry \? el\('div', \{ class: 'aj-md-menu', role: 'menu' \},\s*later\.map\(\(c\) => el\('button', \{[^\n]*onclick: \(\) => \{ void carry\(c\); \} \}, icon\('moveto'\), `\$\{c\.title\} 주기로 넘기기`\)\)\) as HTMLElement : null;/.test(dr) && /const menuBtn = menu \? el\('button', \{ type: 'button', class: 'aj-chip aj-md-menub'/.test(dr) && /if \(!x \|\| \(edChanges\(e\)\.length && !\(await sendDraft\(e\)\)\)\) return;\s*try \{ await post\(ITEM_URL, \{ id: x\.id, status: 'carried_over', carry_to: c\.id \}\); \}/.test(dr),
    "MD16 [⋯] 에는 «다음 주기로 넘기기» 만 남는다(지금 동작 그대로 · 고친 것이 있으면 먼저 저장하고 넘긴다) · 넘길 주기가 없으면 [⋯] 를 그리지 않는다");
  ok(/open && \(g\.key === 'planned' \|\| g\.key === 'active'\) \? el\('button', \{ type: 'button', class: 'aj-mini aj-pl-colnew'[^\n]*onclick: \(\) => openNewItem\(\{ st: g\.key \}\) \}, icon\('plus'\), '자세히 적기'\)/.test(fnOf(PL, "boardView")) && /quickAdd\(cycle\.id, touchText\('끝낼 일을 적고 \[완료\]를 누르세요', '끝낼 일을 적고 Enter를 누르세요'\), \{\}, '', \(statement\) => openNewItem\(\{ st: 'planned', statement \}\)\)/.test(fnOf(PL, "boardView")),
    "MD17 보드의 한 줄 더하기는 그대로 · 칸 머리와 그 곁에 [자세히 적기](그 칸의 상태를 미리 채운 만들기 모달)");
  ok(/orig = blankDraft\(\{ status: \['planned', 'active', 'done', 'dropped'\]\.includes\(st\) \? st : 'planned', cycle: backlog \|\| !ctx\.cycle \? '' : String\(ctx\.cycle\.id\),\s*owner: backlog \? '' : params\.get\('o'\) \?\? String\(\(state\.me as \{ userId\?: string \} \| null\)\?\.userId \?\? ''\) \}\);/.test(imf),
    "MD17 만들기 — 그 칸의 상태 · 맡은 사람(없으면 나)과 지금 주기를 미리 채운다 · 백로그는 맡은 사람 없이");
  ok(/const againB = x \? null : chipBtn\('저장 후 추가', \(\) => \{ void create\(true\); \}\);/.test(dr) && /const kept = \{ owner: e\.now\.owner, status: e\.now\.status, cycle: e\.now\.cycle, track: e\.now\.track \};/.test(dr) && /e\.orig = blankDraft\(kept\);/.test(dr) && !/저장하고 하나 더/.test(PL),
    "MD17 새 항목의 아래 줄 — [취소] [저장 후 추가] [저장] · [저장 후 추가] 는 같은 모달에 남아 글만 비운다(맡은 사람 · 상태 · 주기 · 구분은 그대로)");
  ok(!/그만두기/.test(PL) && ["cycleModal", "copyModal", "closeModal", "reopenModal"].every((n) => /chipBtn\('취소', close\)/.test(fnOf(PL, n))) && !/chipBtn\('닫기'/.test(PL),
    "FT1 새 주기 · 지난 계획 복사 · 주기 닫기 · 다시 열기 모달의 «그만두기» 도, 항목 모달의 «닫기» 도 «취소»");
  ok(/finally \{ e\.saving = false; e\.paint\(\); holdFocus\(e\); \}/.test(sd) && /if \(ed !== e \|\| !e\.el\.isConnected \|\| e\.el\.contains\(document\.activeElement\)\) return;\s*\(\(e\.el\.querySelector\('\.aj-md-ask \[data-aj-focus\]'\) \?\? e\.el\.querySelector\('\.aj-md'\)\) as HTMLElement \| null\)\?\.focus/.test(fnOf(PL, "holdFocus")),
    "FT2 보내는 동안 잠긴 단추에서 초점이 모달 밖으로 떨어지면 모달 안으로 되돌린다(마우스로 [저장] 을 누른 뒤에도 Esc · Ctrl/⌘+Enter 가 듣는다)");
  ok(/if \(e\.orig\.status === 'carried_over'\)/.test(dr) && /\} else if \(e\.now\.status === 'proposed'\) \{\s*statusCell = cell\('상태', el\('div', \{ class: 'aj-md-stbox' \}, pill\(ITEM_STATUS_LABEL\.proposed, 'watch'\), chipBtn\('계획으로 받기', \(\) => \{ e\.now\.status = 'planned'; remount\(\); \}, 'aj-primary'\)\)\);/.test(dr) && /statusChoices\(e\.orig\.status, closedCycle\)/.test(dr),
    "MD18 상태는 칸 고르기(계획 · 진행 · 끝냄 · 버림 · 셈 statusChoices) · 제안인 항목은 «제안» 과 [계획으로 받기](받기도 저장할 때 보낸다)");
  ok(/if \(!was\) opener = openerOf\(host\) \?\? opener;/.test(sk) && /\} else if \(was\) \{ focusOpener\(host, lastItem \? \{ item: lastItem \} : opener\); opener = null; \}/.test(sk) && /\(\(now\.querySelector\('\.aj-md-ask \[data-aj-focus\]'\) \?\? now\.querySelector\('\[data-aj-focus\]'\) \?\? now\.querySelector\('\.aj-md'\)\) as HTMLElement \| null\)\?\.focus/.test(sk),
    "MD19 열리면 초점을 모달에(확인 창이 서 있으면 그 창 · 만들기는 제목 칸) · 닫으면 연 자리(마지막에 본 항목의 카드)로 돌려준다");
  ok(/window\.addEventListener\('beforeunload'/.test(PL) && /if \(!ed \|\| !edChanges\(ed\)\.length \|\| \(window as unknown as \{ livelyDesktop\?: unknown \}\)\.livelyDesktop\) return;/.test(PL), "MD20 고친 것을 담아 둔 채 창을 닫으면 브라우저가 묻는다(데스크톱 앱은 걸지 않는다)");
  const mdText = [...PL.slice(PL.indexOf("function trapTab"), PL.indexOf("let planSeq = 0")).matchAll(/'[^'\n]*'|`[^`\n]*`|"[^"\n]*"/g)].map((m) => m[0]).join("\n");
  ok(mdText.length > 2000 && !/—/.test(mdText), "MD21 모달의 문구에 줄표(—)를 쓰지 않는다", mdText.match(/[^\n]*—[^\n]*/)?.[0]?.slice(0, 120));
  ok(/\.aj-md-(title|props|detail|more|band|menu|foot|fr|dirty)\b/.test(mdCss) && ["aj-md-title", "aj-md-props", "aj-md-detail", "aj-md-more", "aj-md-band", "aj-md-menu", "aj-md-foot", "aj-md-dirty", "aj-md-with", "aj-md-nav", "aj-md-ask", "aj-md-askback", "aj-md-askf", "aj-md-askr", "aj-md-del", "aj-md-err", "aj-md-menuw"].every((c) => new RegExp(`\\.${c}\\b`).test(mdCss) && new RegExp(`\\b${c}\\b`).test(PL)),
    "MD22 새 부품은 aj-md-* 이름으로 agile.css 에 있고 화면이 그 이름을 쓴다");
  ok(!/aj-md|itemModalFor|openNewItem/.test(SR), "MD23 스크럼 · 회고(scrum-retro.ts)는 모달을 모른다(손대지 않았다)");
  const srv = read("apps/builtin/agile/server/plan.ts");
  ok(/created_by: r\.created_by, created_at: r\.created_at, updated_at: r\.updated_at,/.test(fnOf(srv, "itemViews")), "BL23 서버의 계획 항목 응답이 created_by 곁에 created_at 을 싣는다");
  ok(!/—/.test([...PL.slice(PL.indexOf("async function renderBacklog")).matchAll(/'[^'\n]*'|`[^`\n]*`/g)].map((m) => m[0]).join("\n")), "BL24 백로그 화면의 문구에 줄표(—)를 쓰지 않는다");
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
