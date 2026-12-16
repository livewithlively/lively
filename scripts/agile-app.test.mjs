// 「애자일」 앱(#5975) — 화면이 보여 주는 묶음 · 날짜 · 줄 다듬기 · 같은 일 알아보기 · 붙여 넣은 글 읽기 · 슬랙 글(web/lib/agile-model.ts)을 값으로, 셸 배선을 소스로 잰다.
//  화면은 두 파일이다 — web/v2/agile.ts(들머리 · 계획) · web/v2/agile-sr.ts(틀 · 스크럼 · 회고, 원준의 «스크럼 · 회고» 앱에서 옮김 #5918).
//  실행: npm run build:web && node scripts/agile-app.test.mjs
//
//  V: 사양 엣지 표 한 행 = 단언 하나 이상(행 이름이 단언 이름 앞에 붙는다).
//  W: 배선 — 시험이 빌드 산출물의 그 모듈을 실제로 불렀나 · 화면이 이 셈을 모듈에서 가져다 쓰나(화면에 사본이 없나).
//  S: 셸 배선 — 앱 표 · 빌트인 패키지 · 렌더러 목록 · 셸 대장 · 라우터 · 사이드바 · 스위치 · CSS 링크 · 화면이 부르는 주소가 서버 정의에 있나.
//  ⚠ 단언을 하나씩 끝까지 센다(첫 실패에서 멈추지 않는다). 변이(빌드 산출물의 셈을 일부러 망가뜨린 판)로 빨간불을 먼저 봤다 —
//   월요일 셈 · 월요일의 직전 영업일 · 사람별 차례 · 맨 앞 세부 항목 · 넘길 후보의 끝낸 줄 · 세부 항목을 센 비율 · 렌더러 목록에서 뺀 판.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
//  주석은 빼고 본다. 머리말에 적힌 낱말이 단언을 통과시키면 그 시험은 아무것도 안 잡는다.
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: 200 })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);

// ───────────────────────── W. 배선 ─────────────────────────
let M = null, loadErr = "";
//  빌드 산출물을 부른다(AGILE_MODEL_JS 는 변이 시험이 망가뜨린 사본을 가리킬 때만 준다).
try { M = await import(pathToFileURL(process.env.AGILE_MODEL_JS || join(root, "public/app/lib/agile-model.js")).href); } catch (e) { loadErr = String(e && e.message); }
ok(!!M, "W0 셈이 잎 모듈(lib/agile-model.ts)에 있고 빌드 산출물로 불린다", loadErr);
const SRC = read("web/lib/agile-model.ts"), UI = code(read("web/v2/agile.ts") + "\n" + read("web/v2/agile-sr.ts"));
if (M) {
  const exported = [...SRC.matchAll(/^export (?:async )?(?:function|const) ([A-Za-z_0-9]+)/gm)].map((m) => m[1]);
  ok(exported.length >= 20 && exported.every((n) => n in M), "W0 소스가 내보내는 이름이 빌드 산출물에 전부 있다(낡은 빌드가 아니다)", exported.filter((n) => !(n in M)));
  const used = ["boardGroups", "peopleGroups", "goalGroups", "progressText", "cycleProgress", "prevBusinessDay", "weekDays", "mondayOf", "addDays", "statusTone", "sessionPromptFor", "slackScrumRows",
    "itemOfLine", "linesOfItems", "simText", "bizBetween", "parseLines", "scrumParts", "scrumSlackText", "scrumSlackHtml", "retroSlackText", "retroSlackHtml", "KPT_SECS", "SIM", "C_SIM", "reopenPlan", "nextCycleOf"];
  const imp = [...UI.matchAll(/import \{([\s\S]*?)\} from '\.\.\/lib\/agile-model\.js'/g)].map((m) => m[1]).join(",");
  ok(used.every((n) => new RegExp(`\\b${n}\\b`).test(imp)), "W0 화면이 셈을 모듈에서 가져온다", used.filter((n) => !new RegExp(`\\b${n}\\b`).test(imp)));
  const copies = [...used, "coreText", "cleanSlack", "itemGroups", "listText", "listHtml", "escHtml", "cleanLines"];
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
}

// ───────────────────────── S. 셸 배선 ─────────────────────────
{
  const APPS = code(read("web/v2/apps.ts"));
  const row = (APPS.match(/\{ key: 'agile',[^\n]*\}/) || [""])[0];
  ok(/route: 'agile'/.test(row) && /kind: 'native'/.test(row) && /icon: 'agile'/.test(row) && /title: '애자일'/.test(row) && /needs: 'agent_record'/.test(row), "S1 앱 표에 애자일 앱 한 줄(주소 agile · native · 아이콘 agile · 에이전트 기록과 같은 스위치)", row.slice(0, 120));
  let pkg = null;
  try { pkg = JSON.parse(read("apps/builtin/agile/lively-app.json")); } catch { /* 아래 단언이 빨간불 */ }
  ok(!!pkg && pkg.id === "agile" && pkg.system?.renderer === "agile" && pkg.system?.route === "#/agile" && pkg.instances?.project === "global" && pkg.instances?.multiplicity === "single", "S2 빌트인 패키지 — 전역 · 하나 · 렌더러 agile · 주소 #/agile", pkg && pkg.system);
  ok(/APP_SYSTEM_RENDERERS = \[[^\]]*"agile"[^\]]*\]/.test(code(read("src/apps/manifest.ts"))), "S3 매니페스트가 받는 렌더러 목록에 agile 이 있다");
  ok(/agile: \{ kind: "app", appId: "agile"/.test(code(read("web/v2/shell-surfaces.ts"))), "S4 셸 대장 — #/agile 은 앱 agile 의 화면");
  const MAIN = code(read("web/v2/main.ts"));
  const branch = (MAIN.match(/else if \(page === 'agile'\) \{[\s\S]*?\n {4}\} else if/) || [""])[0];
  ok(/ensureSingletonAppInstance\('agile'/.test(branch) && /await renderAgileApp\(tab\.center, segs, params\)/.test(branch) && /markActive\('agile'\)/.test(branch) && /featureOn\('agent_record'\)/.test(branch),
    "S5 라우터 — #/agile 갈래가 스위치를 보고 인스턴스를 확보하고 화면을 그린다", branch.slice(0, 80));
  ok(/agile: '#\/agile'/.test(MAIN), "S5 앱 인스턴스의 정본 주소가 #/agile");
  ok(/s0 === 'agile'/.test(code(read("web/lib/side-owner.ts"))), "S6 사이드바의 주인 판정이 #/agile 을 안다");
  const SEED = code(read("src/apps/seed.ts")), SWITCH = code(read("src/capabilities/record-switch.ts"));
  ok(/\[AGILE_APP_ID\]: agentRecordEnabled/.test(SEED) && /only: \[AGENT_RECORD_APP_ID, AGILE_APP_ID\]/.test(SWITCH), "S6 빌트인 패키지는 에이전트 기록의 스위치에 묶이고, 켜는 그 자리에서 함께 깔린다");
  const HTML = read("public/index.html");
  ok(HTML.indexOf("styles/41-agile.css") > HTML.indexOf("styles/39-ds3.css") && HTML.indexOf("styles/39-ds3.css") > 0, "S7 스타일이 3판 토큰 뒤에 걸린다");
  const CSS = read("public/styles/41-agile.css").replace(/\/\*[\s\S]*?\*\//g, "");
  ok(CSS.length > 2000 && !/#[0-9a-fA-F]{3,8}\b/.test(CSS) && !/rgba?\(|hsla?\(/.test(CSS), "S7 화면 스타일은 색을 직접 적지 않고 토큰만 쓴다", (CSS.match(/#[0-9a-fA-F]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)/g) || []).slice(0, 5));
  //  이름이 셸과 부딪치지 않게 — 화면의 모든 규칙이 aj- 이름 아래에 있다(옮겨 온 앱의 .card · .chip · .seg 가 셸 것을 덮지 않는다).
  const sels = [...CSS.replace(/@(?:container|media|supports)[^{]*\{/g, "").matchAll(/(^|\})\s*([^{}@]+)\{/g)].map((m) => m[2].trim()).filter((x) => x && !/^(from|to|\d+%)/.test(x));
  const loose = sels.flatMap((x) => x.split(",")).map((x) => x.trim()).filter((x) => !/\.aj-/.test(x) && !/^:root/.test(x));
  ok(sels.length > 200 && !loose.length, "S7 모든 선택자가 aj- 이름을 품는다(셸 이름과 부딪치지 않는다)", loose.slice(0, 5));

  //  화면이 부르는 주소가 서버의 도구 정의(record-spec)에 같은 방법으로 있다 — 주소 이름을 한쪽만 바꾸면 여기서 빨간불.
  const norm = (p) => p.replace(/\$\{[^}]*\?[^}]*\}/g, "").replace(/\?.*$/, "").replace(/\$\{[^}]*\}/g, ":x").replace(/:[a-z_]+/g, ":x");
  const routes = new Set([...read("src/capabilities/record-spec.ts").matchAll(/rest: \{ method: "(GET|POST)", path: "([^"]+)" \}/g)].map((m) => `${m[1]} ${norm(m[2])}`)
    .concat([...read("src/capabilities/agile-slack.ts").matchAll(/method: "(GET|POST)", paths: \["([^"]+)"\]/g)].map((m) => `${m[1]} ${norm(m[2])}`)));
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
  ok(/import \{[^}]*\bspawnSession\b[^}]*\} from '\.\/quick-session\.js'/.test(UI) && /spawnSession\(sessionPromptFor\(x\), \{ projectName: x\.statement, \.\.\.\(typeof node === 'string' \? \{ node \} : \{\}\) \}\)/.test(sess)
    && /pickRunNode\(b, /.test(sess) && /if \(node === null/.test(sess)
    && /\/links`, \{ add_project_ids: \[pid\], via: 'session' \}/.test(sess) && /location\.hash = '#\/s\/'/.test(sess) && /openItemSession\(/.test(UI.replace(sess, "")),
    "S10 서랍의 «이 항목으로 세션 열기» — 홈과 같은 길로 세션을 열고(항목 이름의 프로젝트 · #6023 먼저 실행 컴퓨터를 묻고 그만두면 멈춘다) 그 프로젝트를 via session 으로 이은 뒤 그 세션으로 간다", sess.slice(0, 200));
  //  옮겨 온 화면은 이름마다 aj- 가 붙는다(h() 가 붙인다) — 찾는 쪽 글이 이름을 맨 채로 적으면 null 이라 화면이 통째로 죽는다(2026-12-09 프리뷰에서 실측).
  const SR = code(read("web/v2/agile-sr.ts"));
  const bare = [...SR.matchAll(/(?:\$|querySelector(?:All)?)\(\s*'([^']*)'/g)].map((m) => m[1]).filter((q) => /[#.][A-Za-z]/.test(q) && /[#.](?!aj-)[A-Za-z]/.test(q.replace(/\[[^\]]*\]/g, "")));
  ok(SR.length > 10000 && !bare.length, "S12 옮겨 온 화면이 찾는 이름(#id · .class)은 모두 aj- 를 단다", bare.slice(0, 8));

  ok(!/importedMark|importedLink|옮겨 옴/.test(UI) && !/\.aj-imp\b/.test(CSS) && /imported_from/.test(UI), "S11(E18) «옮겨 옴» 칩이 어디에도 없다(원준 2026-12-09) — 옮겨 온 표는 자료로만 읽는다",
    [UI.match(/importedMark|importedLink|옮겨 옴/g), CSS.match(/\.aj-imp\b/g)]);
  //  E17 — 팀 보기 동그라미: 내 줄만 버튼(눌러서 끝냄), 남의 줄은 그림. 요일별 칸 · 고른 날 칸 둘 다.
  const SRC_SR = code(read("web/v2/agile-sr.ts"));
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
  const PL = code(read("web/v2/agile.ts"));
  const fnOf = (src, name) => (src.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`)) || [""])[0];
  const closeD = fnOf(PL, "closeDrawer"), reopenD = fnOf(PL, "reopenDrawer"), reopen = fnOf(PL, "reopenCycle");
  const closePosts = [...PL.matchAll(/status: 'closed'/g)].length;
  ok(closePosts === 1 && /status: 'closed', carry_unfinished/.test(closeD), "P1 주기를 닫는 쓰기는 «주기 닫기» 서랍 한 곳에만 있다", closePosts);
  ok(/chipBtn\('주기 닫기', \(\) => go\(href\(\{ close: 'cycle'/.test(PL), "P1 도구의 «주기 닫기» 는 서랍을 열 뿐이다", PL.match(/chipBtn\('주기 닫기'[^\n]*/)?.[0]);
  ok(/action: \{ label: '되돌리기', run: [\s\S]*reopenCycle\(cycle\.id, prev\)/.test(closeD) && /이 주기에 두기/.test(closeD) && /nextCycleOf\(cycle, cycles\)/.test(closeD),
    "P2 닫는 서랍은 넘겨받을 주기를 보이고 «넘기기 · 이 주기에 두기» 를 고르게 하며, 닫은 뒤 [되돌리기] 가 닫기 직전 상태로 되돌린다", closeD.slice(0, 120));
  ok(/reopenPlan\(items, copies, prev\)/.test(reopen) && /status: 'active'/.test(reopen) && /status: 'dropped', clear: \['cycle_id'\]/.test(reopen) && /status: st\.origStatus/.test(reopen),
    "P3 다시 열기는 셈(reopenPlan)대로 — 주기를 열고 사본을 «버림» 으로 빼며 원래 항목을 되살린다", reopen.slice(0, 160));
  ok(/reopenCycle\(cycle\.id\)/.test(reopenD) && /chipBtn\('주기 다시 열기', \(\) => go\(href\(\{ reopen: 'cycle'/.test(PL), "P3 «주기 다시 열기» 도 서랍에서 한 번 더 묻는다(다음 주기에서 빼 오므로)");
  ok(/x\.status === 'carried_over' && x\.carried_to_id != null \? el\('a'/.test(PL), "P4 «넘긴 항목 보기» 는 정말 넘김인 항목에만 선다");
  //  계획 칸의 차례 — 주기(날짜) 줄 → 집중할 것 → 한눈에(지표) → 보기 고르기 → 보기
  const rp = fnOf(PL, "renderPlan");
  const at = (re) => { const m = rp.search(re); return m < 0 ? Infinity : m; };
  const ord = [at(/class: 'aj-bar' \}, cycleNav\(/), at(/aj-pl-focus/), at(/aj-pl-sum/), at(/aj-pl-viewbar/), at(/tableView\(items\)/)];
  ok(ord.every((v, k) => v < Infinity && (k === 0 || ord[k - 1] < v)), "P5 계획 칸 차례: 주기 줄 → 집중할 것 → 한눈에 → 보기 고르기 → 보기", ord);
  //  보드 칸에 색을 칠하지 않는다(스크럼 팀 보기와 같은 종이)
  const plCss = (read("public/styles/41-agile.css").match(/\.aj-pl-col[^{]*\{[^}]*\}/g) || []).join("\n");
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
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
