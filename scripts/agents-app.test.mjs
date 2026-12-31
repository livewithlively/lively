// 「에이전트」 앱(#5827) — 화면이 보여 주는 수와 한 줄 글(apps/builtin/agent-record/ui/model.ts)을 값으로, 셸 배선을 소스로 잰다.
//  실행: npm run build:web && node scripts/agents-app.test.mjs
//
//  V: 사양 엣지 표 한 행 = 단언 하나 이상(행 이름이 단언 이름 앞에 붙는다). 표는 이 머리말 아래 절마다 적는다.
//  W: 배선 — 시험이 그 모듈을 실제로 불렀나 · 화면이 이 셈을 모듈에서 가져다 쓰나(화면에 사본이 없나).
//  S: 셸 배선 — 앱 표 · 빌트인 패키지 · 렌더러 목록 · 셸 대장 · 라우터 · 사이드바 · 아이콘 · CSS 링크 · 화면이 부르는 주소가 서버 정의에 있나.
//  ⚠ 단언을 하나씩 끝까지 센다(첫 실패에서 멈추지 않는다). 변이(구현을 일부러 망가뜨린 판)로 빨간불을 먼저 봤다 — 행마다 그 변이에서 실패하는 단언이 있다.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
//  주석은 빼고 본다. 머리말에 적힌 낱말이 단언을 통과시키면 그 시험은 아무것도 안 잡는다.
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: Infinity })})`}`); } };
//  값을 글로 바꿔 견주지 않는다 — JSON 으로 바꾸면 NaN 이 null 이 되어 «없음» 과 «0 으로 나눈 값» 이 같아 보인다(변이로 확인).
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);
const near = (got, want, name) => ok(typeof got === "number" && Math.abs(got - want) < 1e-9, name, got);
const at = (value) => ({ at: "2027-01-01", value });

// ───────────────────────── W. 배선 ─────────────────────────
let M = null, loadErr = "";
try { M = await loadAppModule("apps/builtin/agent-record/ui/model.ts"); } catch (e) { loadErr = String(e && e.message); }
ok(!!M, "W0 셈이 화면 없이 불리는 모듈(model.ts)에 있다", loadErr);
const SRC = read("apps/builtin/agent-record/ui/model.ts"), UI = code(read("apps/builtin/agent-record/ui/app.ts") + read("apps/builtin/agent-record/ui/hands.ts"));
if (M) {
  const exported = [...SRC.matchAll(/^export (?:async )?(?:function|const) ([A-Za-z_0-9]+)/gm)].map((m) => m[1]);
  ok(exported.length >= 25 && exported.every((n) => n in M), "W0 소스가 내보내는 이름이 부른 모듈에 전부 있다", exported.filter((n) => !(n in M)));
  //  화면은 이 셈을 모듈에서 가져다 쓴다 — 화면 파일에 같은 이름의 사본을 두지 않는다(두면 시험은 모듈을 재고 화면은 사본을 쓴다).
  const used = ["attainment", "measureCaption", "rowOutcome", "decisionTone", "leadPrediction", "beliefRows", "changeTitle", "turnLabel", "mineFor", "primaryOf", "guardsOf", "changeDays", "sparkPath", "outcomeText", "predictionText", "guardrailOk", "defChangeAt"];
  const imp = (UI.match(/import \{([\s\S]*?)\} from '\.\/model\.js'/) || [, ""])[1];
  ok(used.every((n) => new RegExp(`\\b${n}\\b`).test(imp)), "W0 화면이 셈을 모듈에서 가져온다", used.filter((n) => !new RegExp(`\\b${n}\\b`).test(imp)));
  ok(!used.some((n) => new RegExp(`(?:function|const|let) ${n}\\b`).test(UI)), "W0 화면에 같은 이름의 사본이 없다", used.filter((n) => new RegExp(`(?:function|const|let) ${n}\\b`).test(UI)));
}

if (M) {
  // ───────────────────────── V. 셈과 말 ─────────────────────────
  // A — 달성률: 기준선에서 목표까지의 거리 가운데 온 몫(0~1). 재료가 없으면 «없음»(0% 로 보이면 안 된다).
  near(M.attainment({ baseline: 3.1, target: 3.26, latest: at(3.18) }), 0.5, "A1 기준선에서 목표까지의 절반을 왔으면 0.5");
  eq(M.attainment({ baseline: 3.1, target: 3.26, latest: at(3.1) }), 0, "A2 지금 = 기준선이면 0(경계)");
  eq(M.attainment({ baseline: 3.1, target: 3.26, latest: at(3.26) }), 1, "A2 지금 = 목표면 1(경계)");
  eq(M.attainment({ baseline: 3.1, target: 3.26, latest: at(2.98) }), 0, "A3 기준선보다 나빠지면 0(음수가 되지 않는다)");
  eq(M.attainment({ baseline: 3.1, target: 3.26, latest: at(3.4) }), 1, "A3 목표를 넘으면 1(넘치지 않는다)");
  near(M.attainment({ baseline: 0.25, target: 0.1, latest: at(0.175) }), 0.5, "A4 낮을수록 좋은 지표도 같은 식 — 중간이면 0.5");
  eq(M.attainment({ baseline: null, target: 3.26, latest: at(3) }), null, "A5 기준선이 없으면 없음");
  eq(M.attainment({ baseline: 3.1, target: null, latest: at(3) }), null, "A5 목표가 없으면 없음");
  eq(M.attainment({ baseline: 3.1, target: 3.26, latest: null }), null, "A5 지금 값이 없으면 없음");
  eq(M.attainment({ baseline: 3, target: 3, latest: at(3) }), null, "A5 기준선 = 목표면 없음(0 으로 나누지 않는다)");
  eq(M.attainment({ baseline: 10, target: 0, latest: at(0) }), 1, "A6 지금 값 0 은 값이다(없음이 아니다)");

  // T — 방향: 좋아졌나(+1) · 나빠졌나(−1) · 같나(0)
  eq(M.trend({ baseline: 3.1, target: 3.26, latest: at(3.2) }), 1, "T1 목표가 위 — 오르면 +1");
  eq(M.trend({ baseline: 3.1, target: 3.26, latest: at(2.98) }), -1, "T1 목표가 위 — 내리면 −1");
  eq(M.trend({ baseline: 3.1, target: 3.26, latest: at(3.1) }), 0, "T1 기준선과 같으면 0(경계)");
  eq(M.trend({ baseline: 0.25, target: 0.1, latest: at(0.2) }), 1, "T2 목표가 아래 — 내리면 +1");
  eq(M.trend({ baseline: 4, target: null, direction: "down", latest: at(4.5) }), -1, "T3 목표 없음 + 방향 down — 오르면 −1");
  eq(M.trend({ baseline: 4, target: null, latest: at(4.5) }), 1, "T3 목표도 방향도 없으면 오르는 것이 좋다");
  eq(M.trend({ baseline: null, target: 3, latest: at(3) }), null, "T4 기준선이 없으면 없음");
  eq(M.trend({ baseline: 3, target: 4, latest: null }), null, "T4 지금 값이 없으면 없음");

  // G — 넘으면 안 되는 선: 선 위에 정확히 있으면 지킨 것
  eq(M.guardrailOk({ low: null, high: 4, latest: at(3.8) }), true, "G1 위 선 4 에 3.8 은 지킴");
  eq(M.guardrailOk({ low: null, high: 4, latest: at(4) }), true, "G1 위 선 4 에 정확히 4 는 지킴(이하 · 경계)");
  eq(M.guardrailOk({ low: null, high: 4, latest: at(4.2) }), false, "G1 위 선 4 에 4.2 는 넘음");
  eq(M.guardrailOk({ low: 90, high: null, latest: at(90) }), true, "G2 아래 선 90 에 정확히 90 은 지킴(이상 · 경계)");
  eq(M.guardrailOk({ low: 90, high: null, latest: at(85) }), false, "G2 아래 선 90 에 85 는 넘음");
  eq(M.guardrailOk({ low: 90, high: 110, latest: at(100) }), true, "G3 위 · 아래 선 사이면 지킴");
  eq(M.guardrailOk({ low: 90, high: 110, latest: at(111) }), false, "G3 위로 벗어나면 넘음");
  eq(M.guardrailOk({ low: 90, high: 110, latest: at(89) }), false, "G3 아래로 벗어나면 넘음");
  eq(M.guardrailOk({ low: null, high: null, latest: at(1) }), null, "G4 선이 없으면 없음");
  eq(M.guardrailOk({ low: null, high: 4, latest: null }), null, "G4 값이 없으면 없음");
  eq(M.guardrailOk({ low: 0, high: null, latest: at(-1) }), false, "G4 아래 선 0 도 선이다 — −1 은 넘음");

  // D — 계산법이 바뀐 자리
  eq(M.defChangeAt([{ ...at(1), def_id: 1 }, { ...at(2), def_id: 4 }, { ...at(3), def_id: 4 }]), 1, "D1 계산법 번호 1,4,4 — 둘째 관측(순번 1)부터 새 계산법");
  eq(M.defChangeAt([{ ...at(1), def_id: 1 }, { ...at(2), def_id: 1 }]), null, "D1 한 계산법뿐이면 없음");
  eq(M.defChangeAt([]), null, "D1 관측이 없으면 없음");
  eq(M.defChangeAt([{ ...at(1), def_id: 1 }, at(2), { ...at(3), def_id: 1 }]), null, "D1 번호 없는 관측이 섞여도 바뀐 것으로 보지 않는다");

  // S — 추이선
  {
    const pts = [at(3.1), at(2.95), at(2.98)], W = 120, H = 36;
    const s = M.sparkPath(pts, W, H, [3.26]);
    eq((s.d.match(/[ML]/g) || []).join(""), "MLL", "S1 관측 셋 = 이어진 세 점");
    ok(s.xs.length === 3 && s.xs[0] < s.xs[1] && s.xs[1] < s.xs[2], "S1 점이 왼쪽에서 오른쪽으로 놓인다", s.xs);
    ok(s.xs.every((x) => x >= 0 && x <= W) && s.ys.every((y) => y >= 0 && y <= H), "S1 좌표가 전부 판 안", [s.xs, s.ys]);
    ok(s.ys[0] < s.ys[1] && s.ys[2] < s.ys[1], "S1 큰 값이 위(세로 좌표가 작다)", s.ys);
    eq(s.last, { x: s.xs[2], y: s.ys[2] }, "S1 마지막 점 = 마지막 관측");
    const goalY = M.sparkY(pts, H, 3.26, [3.26]);
    ok(goalY >= 0 && goalY < Math.min(...s.ys), "S1 목표가 관측 전부보다 높으면 목표 선이 모든 관측보다 위", goalY);
    const one = M.sparkPath([at(3.8)], W, H, [4]);
    ok(one.d === "" && one.last && one.last.x === W / 2 && one.last.y >= 0 && one.last.y <= H, "S2 관측 하나 = 선 없이 가로 가운데 점 하나", one);
    const none = M.sparkPath([], W, H, [4]);
    ok(none.d === "" && none.last === null && none.xs.length === 0, "S2 관측이 없으면 아무것도 없다", none);
    const flat = M.sparkPath([at(5), at(5)], 100, 30);
    ok(flat.ys.every(Number.isFinite) && flat.xs.every(Number.isFinite) && Number.isFinite(M.sparkY([at(5)], 30, 5)), "S3 값이 전부 같아도 좌표가 유한하다", flat);
    eq(M.sparkPath(pts, W, H, [null, undefined, NaN]), M.sparkPath(pts, W, H, []), "S3 범위에 빈 값 · 수가 아닌 값이 섞이면 없는 것으로 본다");
  }

  // C — 지표 설명 한 줄과 색
  const prim = (o) => ({ role: "primary", unit: "%", baseline: 3.1, target: 3.26, low: null, high: null, latest: at(3.18), ...o });
  const guard = (o) => ({ role: "guardrail", unit: "%", baseline: null, target: null, low: null, high: 4, latest: at(3.8), ...o });
  eq(M.measureCaption(prim({})), { text: "3.1에서 목표 3.26%까지 · 50%", tone: "" }, "C1 대표 — 기준선 → 목표 · 달성률");
  eq(M.measureCaption(prim({ latest: at(2.98) })), { text: "기준선 3.1% 보다 낮음 · 목표 3.26%", tone: "warn" }, "C2 기준선보다 나빠지면 달성률 대신 그 사실을 주의 색으로");
  eq(M.measureCaption(prim({ baseline: 4, target: 3, latest: at(4.5) })), { text: "기준선 4% 보다 높음 · 목표 3%", tone: "warn" }, "C2 낮을수록 좋은 지표가 올랐으면 «높음»");
  eq(M.measureCaption(prim({ latest: null })), { text: "3.1에서 목표 3.26%까지", tone: "" }, "C3 지금 값이 없으면 달성률을 적지 않는다");
  eq(M.measureCaption(prim({ baseline: null, latest: null })), { text: "목표 3.26%", tone: "" }, "C3 목표만 있으면 목표만");
  eq(M.measureCaption(prim({ baseline: null, target: null, latest: null })), { text: "", tone: "" }, "C3 아무것도 없으면 빈 글");
  eq(M.measureCaption(guard({})), { text: "4% 이하 · 한도 안", tone: "" }, "C4 선을 지키면 «선 안»");
  eq(M.measureCaption(guard({ latest: at(4.2) })), { text: "4% 이하 · 한도를 넘음", tone: "bad" }, "C4 선을 넘으면 위험 색");
  eq(M.measureCaption(guard({ latest: null })), { text: "4% 이하", tone: "" }, "C4 값이 없으면 선만");
  eq(M.measureCaption(guard({ high: null, low: 90, latest: at(95) })), { text: "90% 이상 · 한도 안", tone: "" }, "C4 아래 선은 «이상»");

  // P — 예상 한 줄
  const pred = (o) => ({ id: 1, kind: "numeric", metric_label: "유료 전환율", unit: "%", low: 3.25, high: 3.5, outcome: null, ...o });
  eq(M.predictionText(pred({})), "유료 전환율 3.25~3.5%", "P1 범위");
  eq(M.predictionText(pred({ high: null })), "유료 전환율 3.25% 이상", "P1 아래만 있으면 «이상»");
  eq(M.predictionText(pred({ low: null })), "유료 전환율 3.5% 이하", "P1 위만 있으면 «이하»");
  eq(M.predictionText(pred({ segment: "실험", delta_vs: "대조" })), "유료 전환율(실험) 3.25~3.5% (대조 대비)", "P1 대상 집단은 괄호, 견줄 축은 «대비»");
  eq(M.predictionText(pred({ delta_vs: "baseline" })), "유료 전환율 3.25~3.5% (앞 값 대비)", "P1 앞 값과 견주는 예상");
  eq(M.predictionText(pred({ low: 0, high: 5 })), "유료 전환율 0~5%", "P1 아래가 0 인 범위(0 은 값이다)");
  eq(M.predictionText(pred({ metric_label: null })), "지표 3.25~3.5%", "P1 지표 이름이 없으면 «지표»");
  eq(M.predictionText({ id: 2, kind: "signal", signal_md: "문의가 는다", low: null, high: null, outcome: null }), "문의가 는다", "P2 신호는 그 문장");
  eq(M.predictionText({ id: 3, kind: "none", none_reason: "되돌리기 쉬움", low: null, high: null, outcome: null }), "예상을 적지 않음: 되돌리기 쉬움", "P2 적지 않은 예상은 이유와 함께");

  // O — 결과 한 줄과 색
  eq(M.outcomeText(pred({ outcome: { actual: 3.3, baseline: 3.1, in_range: true } })), { text: "3.1 → 3.3% · 예상 안", tone: "good" }, "O1 범위 안 = 좋음");
  eq(M.outcomeText(pred({ outcome: { actual: 3.02, baseline: null, in_range: false } })), { text: "3.02% · 예상 밖", tone: "bad" }, "O1 범위 밖 = 나쁨");
  eq(M.outcomeText(pred({ outcome: { actual: 3.02, baseline: 2.95, in_range: null, def_changed: true } })), { text: "2.95 → 3.02% · 범위를 정하지 않음(계산법이 바뀜)", tone: "mute" }, "O1 판정이 비면 중립 — 계산법이 바뀌었다고 적는다");
  eq(M.outcomeText(pred({ outcome: { actual: 3.02, baseline: null } })).tone, "mute", "O1 판정 칸이 아예 없어도 중립(밖으로 보지 않는다)");
  eq(M.outcomeText(pred({ due: "2027-02-15" })), { text: "02.15에 결과 확인", tone: "wait" }, "O2 결과 전 — 볼 날을 기다림 색으로");
  eq(M.outcomeText(pred({})).tone, "wait", "O2 볼 날이 없어도 기다림 색");
  const sig = (o) => M.outcomeText({ id: 2, kind: "signal", low: null, high: null, outcome: { actual: null, baseline: null, in_range: null, signal_observed: o } }).tone;
  eq([sig("yes"), sig("partly"), sig("no")], ["good", "mute", "bad"], "O3 신호 — 봤다 · 일부 · 못 봤다");
  eq(M.outcomeText({ id: 3, kind: "none", low: null, high: null, outcome: null }), { text: "", tone: "mute" }, "O3 적지 않은 예상에는 결과 글이 없다");

  // R — 결정 한 줄의 결과
  eq(M.rowOutcome({ status: "rejected", predictions: [pred({ due: "2027-02-15" })] }), null, "R1 받아들이지 않은 결정은 결과를 기다리지 않는다");
  eq(M.rowOutcome({ status: "cancelled", predictions: [pred({ due: "2027-02-15" })] }), null, "R1 접은 결정도 기다리지 않는다");
  eq(M.rowOutcome({ status: "decided", predictions: [pred({ due: "2027-02-15" })] }), { text: "02.15에 결과 확인", tone: "wait" }, "R2 진행 중인 결정은 볼 날을 보인다");
  eq(M.rowOutcome({ status: "reviewed", predictions: [pred({ outcome: { actual: 3.3, baseline: 3.1, in_range: true } })] }), { text: "3.3% · 예상 안", tone: "good" }, "R3 결과가 있으면 값과 판정만(앞 값은 싣지 않는다)");
  eq(M.rowOutcome({ status: "reviewed", predictions: [pred({ outcome: { actual: 3.02, baseline: 2.95, in_range: false } })] }), { text: "3.02% · 예상 밖", tone: "bad" }, "R3 범위 밖");
  eq(M.rowOutcome({ status: "measured", predictions: [pred({ outcome: { actual: 3.02, baseline: 2.95, in_range: null, def_changed: true } })] }), { text: "3.02% · 범위를 정하지 않음", tone: "mute" }, "R3 판정이 비면 «범위를 정하지 않음»");
  eq(M.rowOutcome({ status: "rejected", predictions: [pred({ outcome: { actual: 3.3, baseline: 3.1, in_range: true } })] }), { text: "3.3% · 예상 안", tone: "good" }, "R3 받아들이지 않은 결정이어도 적힌 결과는 보인다");
  const none = { id: 9, kind: "none", none_reason: "되돌리기 쉬움", low: null, high: null, outcome: null };
  eq(M.rowOutcome({ status: "decided", predictions: [none] }), null, "R4 예상이 «적지 않음» 뿐이면 보이지 않는다");
  eq(M.rowOutcome({ status: "decided" }), null, "R4 예상 목록이 없어도 오류 없이 보이지 않는다");
  eq(M.leadPrediction({ status: "decided", predictions: [none, pred({ id: 7 })] })?.id, 7, "R4 줄에 보이는 예상 = «적지 않음» 이 아닌 첫 예상");
  eq(M.leadPrediction({ status: "decided", predictions: null }), null, "R4 예상이 없으면 없음");

  // N — 결정의 점 색
  eq(M.decisionTone({ status: "decided", overridden: true }), "bad", "N1 사람이 뒤집었으면 위험(진행 중이어도 뒤집힘이 먼저)");
  eq(["proposed", "decided", "executing", "awaiting_result"].map((status) => M.decisionTone({ status })), ["live", "live", "live", "live"], "N1 진행 중 넷은 살아 있음");
  eq(["draft", "measured", "reviewed", "rejected", "cancelled"].map((status) => M.decisionTone({ status })), ["off", "off", "off", "off", "off"], "N1 그 밖은 꺼짐");

  // B — 근거 믿음 접기
  {
    const two = M.beliefRows([{ version_id: 1, role: "assumed", claim: "a" }, { version_id: 1, role: "tested", claim: "a" }]);
    ok(two.length === 1 && two[0].claim === "a" && JSON.stringify(two[0].roles) === JSON.stringify(["근거로 삼음", "이 결정으로 시험"]), "B1 같은 판 두 역할 = 한 줄에 역할 둘", two);
    eq(M.beliefRows([{ version_id: 1, role: "assumed" }, { version_id: 1, role: "assumed" }]).map((b) => b.roles), [["근거로 삼음"]], "B1 같은 역할이 겹치면 한 번만");
    eq(M.beliefRows([{ version_id: 2, role: "against" }, { version_id: 1, role: "assumed" }]).map((b) => [b.version_id, b.roles]), [[2, ["반대 근거인데 진행"]], [1, ["근거로 삼음"]]], "B1 다른 판은 두 줄 — 처음 나온 순서대로");
    eq(M.beliefRows([{ role: "assumed", claim: "x" }, { role: "assumed", claim: "y" }]).map((b) => b.claim), ["x", "y"], "B2 판 번호가 없는 줄끼리는 접지 않는다");
    eq(M.beliefRows(null), [], "B2 목록이 없으면 빈 목록");
    eq(M.beliefRows([{ version_id: 3, role: "weird" }])[0].roles, ["weird"], "B2 모르는 역할 이름은 그대로");
  }

  // H — 변경안의 머리 한 줄
  eq(M.changeTitle({ kind_label: "결정 승인", effect: "승인하면 …", detail: { decision: { title: "연간 결제에 할인을 붙인다" } } }), "연간 결제에 할인을 붙인다", "H1 결정 승인 = 그 결정의 제목");
  eq(M.changeTitle({ kind_label: "믿음 후보 판정", effect: "지금 판 «A» 을 닫고 …", detail: { candidate: { state: "claim", claim: "요금제 선택 화면에서 나간다" } } }), "요금제 선택 화면에서 나간다", "H1 믿음 = 받아들이려는 답");
  eq(M.changeTitle({ kind_label: "믿음 후보 판정", detail: { candidate: { state: "unknown", claim: null } } }), "모름으로 둔다", "H1 모름으로 두자는 후보");
  eq(M.changeTitle({ kind_label: "결정권", effect: "실험: 사후 검증 → 단독 결정", detail: {} }), "실험: 사후 검증 → 단독 결정", "H1 그 밖 = 서버가 적은 «무엇이 무엇으로»");
  eq(M.changeTitle({ kind_label: "경계" }), "경계", "H1 재료가 없으면 종류 이름");

  // U — 내 차례 한 줄
  eq(M.turnLabel({ kind: "decision_approval", kind_label: "결정 승인", detail: { decision: { title: "연간 결제에 할인을 붙인다" } } }), "결정 승인 · 연간 결제에 할인을 붙인다", "U1 변경안 — 무엇을 · 무엇에 대해");
  eq(M.turnLabel({ kind: "belief_decision", kind_label: "믿음 후보 판정", detail: { question: "어느 단계에서 가장 많이 나가나" } }), "믿음 후보 판정 · 어느 단계에서 가장 많이 나가나", "U1 믿음 변경안은 그 질문");
  eq(M.turnLabel({ kind: "post_review", title: "카드 등록을 미룬다" }), "사후 검증 · 카드 등록을 미룬다", "U1 사후 검증");
  eq(M.turnLabel({ kind: "question", title: "기업 계약 단가는 어디에서 보나", detail: { question: { id: 2 } } }), "질문 · 기업 계약 단가는 어디에서 보나", "U1 질문");
  eq(M.turnLabel({ text: "그 글" }), "그 글", "U1 종류도 제목도 없으면 서버가 적은 글");

  // M — 이 에이전트의 내 일
  {
    const inbox = { to_judge: [{ id: 1, agent: "a" }, { id: 2, agent: "b" }], others: [{ id: 9, kind: "post_review", agent: "a" }, { id: 8, kind: "question", agent: null }, { id: 7, kind: "def_audit" }] };
    eq(M.mineFor(inbox, "a").map((x) => x.id), [1, 9], "M1 그 에이전트의 것만 — 변경안 먼저, 그 밖이 뒤");
    eq(M.mineFor(inbox, "c"), [], "M1 그 에이전트의 것이 없으면 빈 목록");
    eq(M.mineFor(null, "a"), [], "M1 판정함을 못 읽었으면 빈 목록");
    eq(M.mineFor({ to_judge: null }, "a"), [], "M1 칸이 비어도 오류 없이");
  }

  // K — 지난 28일 막대
  {
    const days = M.changeDays([{ at: "2027-02-02" }, { at: "2027-02-02T09:00:00Z" }, { at: "2027-02-01" }, { at: "2027-01-06" }, { at: "2027-01-05" }, { at: "2027-02-03" }, { at: null }, {}], "2027-02-02");
    eq(days.length, 28, "K1 칸은 28개");
    eq([days[27], days[26]], [2, 1], "K1 마지막 칸이 오늘, 그 앞이 어제");
    eq(days[0], 1, "K1 27일 전이 첫 칸(경계 — 든다)");
    eq(days.reduce((a, b) => a + b, 0), 4, "K1 28일 전(경계 — 안 든다) · 내일 · 날짜 없는 것은 세지 않는다");
    eq(M.changeDays([{ at: "2027-02-02" }], ""), new Array(28).fill(0), "K2 오늘을 알 수 없으면 전부 0(오류 없이)");
  }

  // L — 부른 쪽 표기
  {
    const name = (id) => ({ "m-growth": "그로스" }[id] ?? id);
    eq([M.actorLabel("agent:conversion", name), M.actorLabel("role:admin", name), M.actorLabel("right:7", name), M.actorLabel("system", name)], ["에이전트 conversion", "관리자", "결정권에 따라", "시스템"], "L1 에이전트 · 관리자 · 결정권 · 시스템");
    eq([M.actorLabel("policy:own-schedule", name), M.actorLabel("policy:app-agent", name)], ["에이전트가 스스로", "정해 둔 규칙에 따라"], "L1 사람이 판정하지 않은 확정 — 규칙 이름을 그대로 보이지 않는다(#6802)");
    eq(M.actorLabel("m-growth", name), "그로스", "L1 구성원은 이름으로");
    eq(M.actorLabel("m-growth"), "m-growth", "L1 이름 함수가 없으면 id 그대로");
    eq([M.actorLabel(null, name), M.actorLabel(undefined), M.actorLabel("")], ["", "", ""], "L1 없으면 빈 글");
  }

  // F · Y — 값 · 날짜 표기
  eq([M.fmtVal(3.256, "%"), M.fmtVal(3.254), M.fmtVal(3.10)], ["3.26%", "3.25", "3.1"], "F1 둘째 자리까지 반올림하고 뒤의 0 을 뗀다 · 단위는 붙여 쓴다");
  eq([M.fmtVal(0), M.fmtVal(0, "%")], ["0", "0%"], "F1 0 은 «0» 이다");
  eq([M.fmtVal(null), M.fmtVal(undefined, "%"), M.fmtVal("abc"), M.fmtVal(NaN)], ["–", "–", "–", "–"], "F1 없는 값 · 수가 아닌 값은 «–»(단위도 붙이지 않는다)");
  eq([M.dayLabel("2027-02-01"), M.dayLabel("2027-02-01T09:00:00Z"), M.dayLabel(null), M.dayLabel(undefined)], ["02.01", "02.01", "", ""], "Y1 날짜는 MM.DD · 없으면 빈 글");
  //  때까지 온 날짜는 보는 사람의 시간대로 — 2026-12-22 QA 에서 한국의 새벽 4시에 생긴 것이 하루 앞(12.21)으로 보였다.
  const tz = process.env.TZ; process.env.TZ = "Asia/Seoul";
  eq(["2026-12-21T19:50:35.922Z", "2026-12-21T14:59:59Z", "2026-12-31T15:00:00Z", "2026-12-21", "2026-12-21T이상한 값"].map(M.dayLabel), ["12.22", "12.21", "01.01", "12.21", "12.21"], "★ Y1 때까지 온 날짜는 보는 사람의 시간대로, 날짜만 온 것은 그대로");
  if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;

  // Q — 대표 지표 · 선 고르기
  {
    const goals = [{ measures: [{ role: "guardrail", label: "g1" }, { role: "secondary", label: "s" }] }, { measures: [{ role: "primary", label: "p" }, { role: "guardrail", label: "g2" }] }, {}];
    eq(M.primaryOf(goals)?.label, "p", "Q1 대표 지표 = 여러 목적에 걸쳐 역할이 대표인 첫 지표");
    eq(M.guardsOf(goals).map((m) => m.label), ["g1", "g2"], "Q1 지켜야 할 한도는 전부");
    eq(M.primaryOf([{ measures: [{ role: "secondary", label: "s" }] }]), null, "Q1 대표가 없으면 없음");
    eq([M.primaryOf(null), M.guardsOf(undefined), M.guardsOf([{ measures: null }])], [null, [], []], "Q1 목적이 없거나 지표 칸이 비어도 오류 없이");
  }

  // Z — 단계의 색 · 진행 중 판정
  eq(["working", "learning", "probation", "paused", "retired"].map(M.stageTone), ["live", "watch", "watch", "off", "off"], "Z1 일하는 중 = 살아 있음 · 파악/수습 = 지켜봄 · 멈춤/물러남 = 꺼짐");
}

// ───────────────────────── S. 셸 배선 ─────────────────────────
{
  const APPS = code(read("web/v2/apps.ts"));
  const row = (APPS.match(/\{ key: 'agents',[^\n]*\}/) || [""])[0];
  ok(/route: 'agents'/.test(row) && /kind: 'native'/.test(row) && /icon: 'agent'/.test(row) && /title: '에이전트'/.test(row), "S1 앱 표에 에이전트 앱 한 줄(주소 agents · native · 아이콘 agent)", row.slice(0, 120));
  let pkg = null;
  try { pkg = JSON.parse(read("apps/builtin/agent-record/lively-app.json")); } catch { /* 아래 단언이 빨간불 */ }
  ok(!!pkg && pkg.id === "agent-record" && pkg.system?.renderer === "agents" && pkg.system?.route === "#/agents" && pkg.instances?.project === "global" && pkg.instances?.multiplicity === "single", "S2 빌트인 패키지 — 전역 · 하나 · 렌더러 agents · 주소 #/agents", pkg && pkg.system);
  ok(/APP_SYSTEM_RENDERERS = \[[^\]]*"agents"[^\]]*\]/.test(code(read("src/apps/manifest.ts"))), "S3 매니페스트가 받는 렌더러 목록에 agents 가 있다");
  ok(/agents: \{ kind: "app", appId: "agent-record"/.test(code(read("web/v2/shell-surfaces.ts"))), "S4 셸 대장 — #/agents 는 앱 agent-record 의 화면");
  const MAIN = code(read("web/v2/main.ts"));
  const branch = (MAIN.match(/else if \(page === 'agents'\) \{[\s\S]*?\n {4}\} else if/) || [""])[0];
  ok(/ensureSingletonAppInstance\('agent-record'/.test(branch) && /openAppScreen\(tab\.center, 'agent-record', shellFor\(tab\)/.test(branch) && /markActive\('agents'\)/.test(branch), "S5 라우터 — #/agents 갈래가 인스턴스를 확보하고 화면을 그린다", branch.slice(0, 80));
  ok(/'agent-record': '#\/agents'/.test(MAIN), "S5 앱 인스턴스의 정본 주소가 #/agents");
  ok(/s0 === 'agents'/.test(code(read("web/lib/side-owner.ts"))), "S6 사이드바의 주인 판정이 #/agents 를 안다");
  ok(/leaveAppScreen\(tab\.center, page === 'agents' \? 'agent-record' : page === 'welcome' \? 'connect'\s*: isWikiListRoute\(tab\.route\) \? 'company-brain' : page\)/.test(MAIN), "S7 에이전트·가져오기·지식 목록 안의 이동에서는 해당 제품 화면을 치우지 않는다");
  const CSS = read("apps/builtin/agent-record/ui/agents.css");
  ok(CSS.length > 2000 && !/#[0-9a-fA-F]{6}\b/.test(CSS.replace(/\/\*[\s\S]*?\*\//g, "")), "S7 화면 스타일은 색을 직접 적지 않고 토큰만 쓴다", (CSS.replace(/\/\*[\s\S]*?\*\//g, "").match(/#[0-9a-fA-F]{6}\b/g) || []).slice(0, 5));

  //  화면이 부르는 주소가 서버의 도구 정의(record-spec)에 같은 방법으로 있다 — 주소 이름을 한쪽만 바꾸면 여기서 빨간불.
  const SPEC = read("src/capabilities/record-spec.ts");
  const norm = (p) => p.replace(/\$\{[^}]*\}/g, ":x").replace(/:[a-z_]+/g, ":x");
  const routes = new Set([...SPEC.matchAll(/rest: \{ method: "(GET|POST)", path: "([^"]+)" \}/g)].map((m) => `${m[1]} ${norm(m[2])}`));
  //  지금 깨우기(#5827)는 기록 도구가 아니라 따로 선 능력이다(capabilities/record-run.ts — 사람의 화면 · 책임자 · 관리자) — 그 주소도 정의에서 읽는다.
  for (const m of read("src/capabilities/record-run.ts").matchAll(/method: "(GET|POST)", paths: \["([^"]+)"\]/g)) routes.add(`${m[1]} ${norm(m[2])}`);
  const calls = [];
  for (const m of UI.matchAll(/api\((`|')(\/api\/ui\/record\/[^`']*)\1(, \{ method: 'POST')?/g)) calls.push(`${m[3] ? "POST" : "GET"} ${norm(m[2])}`);
  for (const m of UI.matchAll(/send\([a-z]+, (`|')(\/api\/ui\/record\/[^`']*)\1/g)) calls.push(`POST ${norm(m[2])}`);
  ok(routes.size >= 30, "S8 서버 정의에서 주소를 읽었다(관측 장치가 살아 있다)", routes.size);
  ok(calls.length >= 8 && calls.every((c) => routes.has(c)), "S8 화면이 부르는 주소가 전부 서버 정의에 같은 방법으로 있다", calls.filter((c) => !routes.has(c)));
  const need = ["GET /api/ui/record/agents", "GET /api/ui/record/agents/:x", "GET /api/ui/record/inbox", "POST /api/ui/record/changes/:x/judge", "POST /api/ui/record/assessments", "POST /api/ui/record/questions/:x/answer", "POST /api/ui/record/reviews/:x/confirm", "POST /api/ui/record/metric-defs/:x/audit"];
  ok(need.every((c) => calls.includes(c)), "S8 화면이 읽기 셋과 사람의 판정 다섯을 전부 부른다", need.filter((c) => !calls.includes(c)));
}

// ───────────────────────── A. 워크스페이스 스위치 — 앱이 설 수 있나 · 깔린 앱과 같은 문인가 ─────────────────────────
//  에이전트 기록은 워크스페이스마다 켜는 기능이다(기본 꺼짐 — 서버 v6/record/enabled.ts). 꺼진 워크스페이스의 화면은 이 기능이 들어오기 전과 같아야 한다.
//  사양 엣지 표(행 = 단언 하나 이상)
//   A1 내 정보에 agent_record 가 없음(옛 서버 · 내 정보를 아직 못 받음) · false · 참이 아닌 값 → 「에이전트」 가 서지 않는다
//   A2 true → 선다
//   A3 꺼진 채 주소(#/agents)로 들어옴 → 기록을 부르지 않고 «꺼 두었다» 를 보인다(최근 기록에 적지 않고 앱 인스턴스도 만들지 않는다)
//   A4 깔린 빌트인 앱의 정본 주소가 셸 앱의 주소와 같음(id 는 다름 — agent-record ↔ agents) → 같은 문이다(앱 찾기에 한 번만)
//   A5 system 이 없는 앱(세션이 만든 보통 앱)은 id 가 셸 앱의 키와 같아도 같은 문이 아니다 · 정본 주소가 어느 셸 앱과도 다르면 아니다 · 주소가 비슷하기만 하면 아니다
//   A6 스위치에 묶이지 않은 줄은 종전 조건 그대로다(hidden · 탭) · 스위치에 묶인 줄도 hidden · 탭이 꺼지면 서지 않는다
//   A7 종전에 가리던 것(id 가 셸 앱의 키와 같은 빌트인 — 자료 · 분류체계 …)은 그대로 가린다
{
  let G = null, ST = null, gErr = "";
  try { G = await import(pathToFileURL(join(root, "public/app/lib/app-gate.js")).href); ST = await import(pathToFileURL(join(root, "public/app/lib/state.js")).href); } catch (e) { gErr = String(e && e.message); }
  ok(!!G && !!ST && typeof G.appShownBy === "function" && typeof G.shadowedByNative === "function" && typeof ST.featureOn === "function", "W0 판정이 잎 모듈(lib/app-gate · lib/state)에 있고 빌드 산출물로 불린다", gErr);
  if (G && ST) {
    const on = () => true, offFn = () => false;
    const seen = [];
    const spy = (v) => (name) => { seen.push(name); return v; };
    //  featureOn — 내 정보의 그 이름 칸이 true 일 때만 참
    const meBefore = ST.state.me;
    const feat = (me) => { ST.state.me = me; try { return ST.featureOn("agent_record"); } finally { ST.state.me = meBefore; } };
    eq([feat(null), feat(undefined), feat({}), feat({ agent_record: false }), feat({ agent_record: "true" }), feat({ agent_record: 1 }), feat({ agent_record: null }), feat({ other: true })],
      [false, false, false, false, false, false, false, false], "A1 내 정보가 없거나 · 그 칸이 없거나 · true 가 아니면 꺼짐이다(옛 서버 = 꺼짐)");
    eq(feat({ agent_record: true }), true, "A2 내 정보의 agent_record 가 true 면 켜짐이다");
    eq(G.appShownBy({ needs: "agent_record" }, on, offFn), false, "A1 스위치에 묶인 줄은 스위치가 꺼져 있으면 서지 않는다");
    eq(G.appShownBy({ needs: "agent_record", tab: null }, on, spy(true)), true, "A2 스위치가 켜져 있으면 선다");
    eq(seen, ["agent_record"], "A2 스위치는 그 줄에 적힌 이름으로 묻는다");
    eq([G.appShownBy({ needs: "agent_record", hidden: true }, on, on), G.appShownBy({ needs: "agent_record", tab: "context" }, offFn, on)], [false, false], "A6 스위치가 켜져 있어도 hidden 이거나 탭이 꺼져 있으면 서지 않는다");
    eq([G.appShownBy({}, offFn, offFn), G.appShownBy({ tab: null }, offFn, offFn), G.appShownBy({ tab: "context" }, on, offFn), G.appShownBy({ tab: "context" }, offFn, on), G.appShownBy({ hidden: true }, on, on)],
      [true, true, true, false, false], "A6 스위치에 묶이지 않은 줄은 종전 조건 그대로다(스위치가 무엇이든 · hidden · 탭)");
    const natives = [{ key: "sources", route: "sources" }, { key: "agents", route: "agents" }, { key: "taxonomy", route: "taxonomy" }];
    eq(G.shadowedByNative({ id: "agent-record", system: { route: "#/agents" } }, natives), true, "A4 정본 주소가 셸 앱의 주소와 같으면 id 가 달라도 같은 문이다");
    eq([G.shadowedByNative({ id: "sources", system: { route: "#/sources" } }, natives), G.shadowedByNative({ id: "taxonomy", system: {} }, natives), G.shadowedByNative({ id: "sources", system: { route: null } }, natives)],
      [true, true, true], "A7 id 가 셸 앱의 키와 같은 빌트인은 종전처럼 같은 문이다(정본 주소가 없어도)");
    eq([G.shadowedByNative({ id: "agents", system: null }, natives), G.shadowedByNative({ id: "agents" }, natives), G.shadowedByNative({ id: "sources", system: null }, natives)],
      [false, false, false], "A5 system 이 없는 보통 앱은 id 가 셸 앱의 키와 같아도 같은 문이 아니다");
    eq([G.shadowedByNative({ id: "inbox", system: { route: "#/inbox" } }, natives), G.shadowedByNative({ id: "x", system: { route: "#/agents2" } }, natives), G.shadowedByNative({ id: "x", system: { route: "#/agent" } }, natives),
      G.shadowedByNative({ id: "x", system: { route: "agents" } }, natives), G.shadowedByNative({ id: "ai-session", system: { route: "#/s/{subject_ref}" } }, natives), G.shadowedByNative({ id: "agent-record", system: { route: "#/agents" } }, [])],
      [false, false, false, false, false, false], "A5 정본 주소가 어느 셸 앱과도 다르거나 비슷하기만 하면 같은 문이 아니다 · 셸 앱이 없으면 아니다");
  }
  //  배선 — 화면이 이 판정을 실제로 쓴다(사본 없이). 판정을 재도 화면이 안 쓰면 꺼진 워크스페이스에 앱이 선다.
  const APPS = code(read("web/v2/apps.ts")), RAIL = code(read("web/v2/rail.ts")), MAIN = code(read("web/v2/main.ts")), UI2 = code(read("apps/builtin/agent-record/ui/app.ts")), STATE = code(read("web/lib/state.ts"));
  const row = (APPS.match(/\{ key: 'agents',[^\n]*\}/) || [""])[0];
  ok(/needs: 'agent_record'/.test(row), "A1 앱 표의 에이전트 줄이 스위치(agent_record)에 묶여 있다", row.slice(0, 160));
  //  #5918 — 암호 관리(vault)도 스위치에 묶였다(scripts/vault-switch.test.mjs). 그 밖의 줄은 종전 그대로다.
  ok(isDeepStrictEqual((APPS.match(/needs: '[a-z_]+'/g) || []), ["needs: 'agent_record'", "needs: 'agile'", "needs: 'vault'"]), "A6 스위치에 묶인 줄은 에이전트 · 애자일(#5975 — 제 스위치) · 암호 관리 셋이다(다른 줄은 종전 그대로)", (APPS.match(/needs: '[a-z_]+'/g) || []));
  ok(/return appShownBy\(a, navOn, featureOn\) && productOn\(state.me, a.key\)/.test(APPS) && /export function visibleApps\(\): AppDef\[\] \{\s+const shown = APPS\.filter\(appShown\)/.test(APPS) && /product\.sections\.filter\(sectionShown\)/.test(APPS), "A1 앱 찾기 · 통합검색 · 최근 줄이 읽는 목록(visibleApps)이 이 판정을 쓴다");
  ok(/!shadowedByNative\(app, APPS\)/.test(APPS) && /sApps\.filter\(separateApp\)/.test(APPS) && !/x\.kind === 'native' && x\.key === a\.id/.test(APPS), "A4 앱 찾기의 깔린 앱 줄이 같은 문 판정을 쓴다(id 만 견주던 사본이 없다)");
  {
    const rows = [...APPS.matchAll(/\{ key: '([a-z0-9]+)',[^\n]*? route: '([a-z0-9]+)'/g)].map(([, key, route]) => ({ key, route }));
    const twice = readdirSync(join(root, "apps/builtin")).map((d) => JSON.parse(read(`apps/builtin/${d}/lively-app.json`) || "{}")).filter((a) => a.system?.route?.startsWith("#/") && !a.system.route.includes("{") && !G.shadowedByNative(a, rows));
    ok(rows.length > 10 && !twice.length, "A8 주소가 앱 표에 있는 기본 앱은 앱 찾기에 두 번 서지 않는다(액자로 그리는 줄도)", twice.map((a) => a.id));
  }
  ok(/visibleApps\(\)\.filter\(/.test(RAIL) && /if \(a && appShown\(a\)\)/.test(RAIL) && !/!a\.hidden && \(!a\.tab \|\| navOn\(a\.tab\)\)/.test(RAIL) && !/!a\.hidden && !order\.includes\(a\.key\) && \(!a\.tab/.test(RAIL), "A1 레일의 최근 칸 · 고정 칸이 같은 판정을 쓴다(조건의 사본이 없다)", (RAIL.match(/appShown\(a\)/g) || []).length);
  ok(/return !!state\.me && \(state\.me as any\)\[name\] === true;/.test(STATE), "A1 화면의 스위치 읽기는 true 일 때만 참이다(값을 못 받으면 꺼짐)");
  const branch = (MAIN.match(/else if \(page === 'agents'\) \{[\s\S]*?\n {4}\} else if/) || [""])[0];
  const gated = (branch.match(/if \(featureOn\('agent_record'\)\) \{[\s\S]*?\n {6}\}/) || [""])[0];
  ok(/noteAppUse\('agents'\)/.test(gated) && /ensureSingletonAppInstance\('agent-record'/.test(gated) && !/noteAppUse\('agents'\)/.test(branch.replace(gated, "")) && !/ensureSingletonAppInstance/.test(branch.replace(gated, "")),
    "A3 꺼진 워크스페이스에서는 최근 기록에 적지 않고 앱 인스턴스도 만들지 않는다(라우터)", gated.slice(0, 80));
  const render = (UI2.match(/export async function renderAgentsApp[\s\S]*?\n\}/) || [""])[0];
  const offAt = render.indexOf("if (!featureOn('agent_record'))"), firstLoad = Math.min(...["renderList(", "renderInbox(", "renderAgent("].map((n) => { const i = render.indexOf(n); return i < 0 ? Infinity : i; }));
  const offBlock = offAt >= 0 ? render.slice(offAt, firstLoad) : "";
  ok(offAt > 0 && offAt < firstLoad && /return;/.test(offBlock) && /꺼 두었어요/.test(offBlock) && !/api\(/.test(offBlock), "A3 꺼진 채 주소로 들어오면 기록을 부르기 전에 «꺼 두었다» 를 보이고 끝낸다", [offAt, firstLoad]);
}

// ───────────────────────── D. 동적 설정(#5827 · 대표 결정 2026-12-01 «앱 판을 올리지 않고 에이전트 설정을 바꾼다») ─────────────────────────
//  사양 엣지 표
//   D1 때의 말 — 고르기 쉬운 때는 그 이름 · 매일 · 평일 · 매주 하루 · 매시간(분 포함) · 낮 12시 · 밤 12시 · 겹빈칸 · 그 밖은 cron 그대로 · 빈 값
//   D2 새 리듬 key — 겹치지 않는 가장 작은 r<n> · 빈 목록이면 r1
//   D3 새 에이전트 key — 서버 꼴(소문자로 시작 · 2~40자 · 소문자 · 숫자 · 하이픈) · 때마다 다르다
//   D4 바뀐 칸만 — 같으면 빈 것 · 도구는 차례 무관 · 빈 글은 «없음» 과 같다 · 역할과 업무의 저장 경로를 분리 · 도구를 처음 고르면(null → []) 바뀐 것
//   D5 실행 상태 — 도는 중 · 기다리는 중은 살아 있음 · 실패는 나쁨 · 그 밖은 꺼짐 · 상태 말
//   D6 실행 비용 — 토큰 · 달러(있는 것만) · 만 토큰 이상은 «천» 으로 · 1센트 아래는 셋째 자리
//   D7 때 — 빈 값 · 틀린 값은 빈 글
//   D8 회사 목표의 차례 — 위 목적 다음에 그 아래(한 단 들여) · 들여쓰기는 두 단까지 · 둘 이상의 위에 걸린 목적은 한 번만 · 위가 안 보이면 뿌리 · 고리도 빠지지 않는다
//   S9 화면 — 설정 탭 · 저장은 바뀐 칸 셈(specPatch)을 모듈에서 가져다 쓴다 · 깨우기는 동의 표지(consent_required)를 다룬다 · 새 에이전트 서랍 · 회사 목표를 읽는다
if (M) {
  eq(["0 9 * * 1-5", "0 9 * * *", "0 9 * * 1"].map(M.cronLabel), ["평일 아침 9시", "매일 아침 9시", "매주 월요일 아침 9시"], "D1 고르기 쉬운 때는 그 이름");
  eq(["30 8 * * *", "0 14 * * 1-5", "15 13 * * 3", "0 * * * *", "45 * * * *"].map(M.cronLabel), ["매일 오전 8시 30분", "평일 오후 2시", "매주 수요일 오후 1시 15분", "매시간", "매시간 45분"], "D1 흔한 꼴은 말로");
  eq([M.cronLabel("0 12 * * *"), M.cronLabel("0 0 * * *"), M.cronLabel("0  9  * * 1-5")], ["매일 오후 12시", "매일 오전 12시", "평일 아침 9시"], "D1 낮 12시 · 밤 12시 · 겹빈칸");
  eq([M.cronLabel("*/10 * * * *"), M.cronLabel("0 9 1 * *"), M.cronLabel(""), M.cronLabel(null)], ["*/10 * * * *", "0 9 1 * *", "정해 둔 시간 없음. 바깥 앱이 알리거나 [지금 실행]을 누르면 실행해요", "정해 둔 시간 없음. 바깥 앱이 알리거나 [지금 실행]을 누르면 실행해요"], "D1 그 밖은 cron 그대로 · 빈 값은 «정해 둔 때 없음»(#5827 2단계)");
  eq([M.nextRoutineKey([]), M.nextRoutineKey(["r1", "r3"]), M.nextRoutineKey(["r2"])], ["r1", "r2", "r1"], "D2 겹치지 않는 가장 작은 r<n>");
  const key = M.newAgentKey(1764565200000);
  ok(/^[a-z][a-z0-9-]{1,39}$/.test(key) && key !== M.newAgentKey(1764565200001), "D3 새 에이전트 key 는 서버 꼴이고 때마다 다르다", key);
  const R = (o = {}) => ({ key: "r1", title: "아침 확인", cron: "0 9 * * 1-5", task_md: "어제 전환을 잰다", enabled: true, ...o });
  const base = { name: "전환 담당", charter_md: "전환을 맡는다", instructions_md: null, tools: ["b", "a"], routines: [R()], stage: "working", sponsor_member: "m1", app_id: null };
  eq(M.specPatch(base, { ...base, tools: ["a", "b"], instructions_md: "  ", routines: [R({ cron: "0  9 * * 1-5" })] }), {}, "D4 같으면 빈 것 — 도구 차례 · 빈 글 · cron 의 겹빈칸은 바뀐 것이 아니다");
  eq(M.specPatch(base, { ...base, routines: [R({ enabled: false })] }), {}, "D4 설정 저장은 업무와 일정을 변경하지 않는다");
  const old = R({ timeout_min: 17, task_id: 23, asked_by: "m2", execution: { model: "test" } });
  eq(M.specPatch({ routines: [old] }, { routines: [{ ...old, enabled: false }], name: "담당" }),
    { name: "담당" }, "D4 옛 업무의 시간 상한과 과업, 부탁한 사람, 실행 설정을 통째로 덮지 않는다");
  eq(M.specPatch({ ...base, tools: null }, { ...base, tools: [] }), { tools: [] }, "D4 도구를 처음 고르면(null → []) 바뀐 것");
  const pc = { ...base, model: "", effort: "high", node: "mac-1" };
  eq([M.specPatch(pc, { ...pc }), M.specPatch(pc, { ...pc, model: "opus" }), M.specPatch(pc, { ...pc, node: "", effort: "" })], [{}, { model: "opus" }, { effort: "", node: "" }], "D4 모델 · 생각 깊이 · 컴퓨터 — 바뀐 칸만 보내고, 기본값으로 되돌리는 것은 빈 글이다");
  eq([M.withNow(M.RUN_MODELS, "claude-old-1").at(-1), M.withNow(M.RUN_MODELS, "opus").length, M.withNow([], "", "x")], [{ value: "claude-old-1", label: "claude-old-1" }, M.RUN_MODELS.length, []], "D4 목록에 없는 지금 값도 한 줄로 보인다 — 저장할 때 말없이 기본값으로 바뀌지 않게");
  eq(M.specPatch(base, { ...base, name: " 가격 담당 ", stage: "paused" }), { name: "가격 담당", stage: "paused" }, "D4 바뀐 칸만 · 글은 앞뒤 빈칸을 뗀다");
  eq(["running", "queued", "failed", "done", "canceled"].map(M.runTone), ["live", "live", "bad", "off", "off"], "D5 실행 상태의 색");
  eq([M.RUN_STATUS.running, M.RUN_STATUS.done, M.RUN_STATUS.failed], ["실행 중", "끝남", "실패"], "D5 실행 상태의 말");
  eq([M.runCost({ tokens: 1234, cost_usd: 0.042 }), M.runCost({ tokens: 25400 }), M.runCost({ cost_usd: 0.004 }), M.runCost({})], ["1,234 토큰 · $0.04", "25천 토큰", "$0.004", ""], "D6 실행 비용");
  eq([M.whenLabel(null), M.whenLabel("아님")], ["", ""], "D7 빈 값 · 틀린 값은 빈 글");
  ok(/^\d{2}\.\d{2} \d{2}:\d{2}$/.test(M.whenLabel("2026-12-01T00:30:00Z")), "D7 때는 월.일 시:분", M.whenLabel("2026-12-01T00:30:00Z"));
  const G = (id, parents = [], children = []) => ({ id, parents: parents.map((x) => ({ id: x })), children: children.map((x) => ({ id: x })) });
  eq(M.goalTree([G(3, [1]), G(1, [], [3, 4]), G(4, [1], [5]), G(5, [4], [6]), G(6, [5])]).map((x) => [x.goal.id, x.depth]), [[1, 0], [3, 1], [4, 1], [5, 2], [6, 2]],
    "D8 위 목적 다음에 그 아래 · 들여쓰기는 두 단까지");
  eq(M.goalTree([G(1, [], [3]), G(2, [], [3]), G(3, [1, 2])]).map((x) => [x.goal.id, x.depth]), [[1, 0], [3, 1], [2, 0]], "D8 둘 이상의 위에 걸린 목적은 한 번만");
  eq(M.goalTree([G(7, [99])]).map((x) => [x.goal.id, x.depth]), [[7, 0]], "D8 위가 안 보이면 뿌리");
  eq(M.goalTree([G(1, [2], [2]), G(2, [1], [1])]).map((x) => x.goal.id).sort(), [1, 2], "D8 고리도 빠지지 않는다");
  ok(/\{ key: 'settings', label: '설정' \}/.test(UI) && /specPatch\(before, now\)/.test(UI) && !/function specPatch/.test(UI), "S9 설정 탭 · 저장은 모듈의 바뀐 칸 셈을 쓴다(화면에 사본이 없다)");
  //  #5827 1단계 — 에이전트는 자기 신원으로 돈다. 깨우기는 앱 동의를 묻지 않는다(동의 표지 · 동의 창이 화면에 없다). 키가 없으면 고칠 사람과 할 일만 말한다.
  ok(!/consent_required/.test(UI) && !/\/grant`/.test(UI) && /account_unavailable/.test(UI) && /\/run`/.test(UI), "S9 깨우기는 동의 창 없이 보낸다 — 동의 표지를 다루지 않는다 · 키가 없으면 그 말");
  ok(/newAgentDrawer\(/.test(UI) && /'\/api\/ui\/record\/goals'/.test(UI) && /goalTree\(goals\)/.test(UI), "S9 새 에이전트 서랍 · 회사 목표를 읽어 차례대로 보인다");
}

// ───────────────────────── X. 노출 경고의 말 · 손발 표시(#5827 1단계 · 격리 리뷰 R4) ─────────────────────────
//   X1 사람이 없으면 ok 한 줄 · X2 두 수를 늘 함께(바로 받는 사람 0명도 적는다) · 약(상한) · X3 비공개 프로젝트 줄 · 무엇이 수를 줄이는지 한 줄
//   X4 데이터 도구는 신원에 데이터소스가 없을 때만 표시 · 신원이 없으면(첫 실행 전) 표시 없음 · 다른 도구는 표시 없음
//   X5 화면 배선 — 판정 카드가 에이전트 변경안의 한 장을 읽어 노출을 붙인다 · 노출 칸이 다시 그릴 때 숨김을 푼다 · 손발 칸이 표시 셈을 모듈에서 쓴다
if (M) {
  const base = { people: 0, direct_people: 0, checked: 5, capped: false, knowledge: { count: 0, top: [] }, sources: { count: 0, top: [] }, db_sources: [], lists: 0, db_note: false };
  const e0 = M.exposureLines(base);
  eq([e0.tone, e0.head], ["ok", "원래 볼 수 없는 자료가 이 에이전트를 통해 전달될 라이블리 구성원은 없어요."], "X1 사람이 없으면 ok 한 줄");
  //  X6 슬랙(#5827 2단계) — 못 셈 · 어느 채널이든 · 상한은 «없음» 이 아니라 경고 · 바깥 사람은 두 열쇠(다리 경로 · 요청 관계)가 다 있어야 «받아요»
  const sl = (o) => M.exposureLines({ ...base, slack: { outside: 0, anywhere: false, external_routes: [], ...o } });
  const err = sl({ errors: ["C0ERR0001: not_in_channel"] });
  ok(err.tone === "warn" && err.lines.some((l) => /다 세지 못했어요\. C0ERR0001: not_in_channel/.test(l)), "X6 못 센 채널은 경고 · 까닭", err);
  ok(sl({ anywhere: true }).tone === "warn" && sl({ outside: 3, capped: true }).lines.some((l) => /3명 이상/.test(l)), "X6 어느 채널이든 · 상한(이상)은 경고");
  ok(sl({ external_routes: [{ bridge: "team-bot", seq: 2 }], external_allowed: false }).lines.some((l) => /바깥 사람이 없어 받지 않아요/.test(l))
    && sl({ external_routes: [], external_allowed: true }).lines.some((l) => /켠 봇 연결이 없어 아직 받지 않아요/.test(l))
    && sl({ external_routes: [{ bridge: "team-bot", seq: 2 }], external_allowed: true }).tone === "warn", "X6 바깥 사람은 두 열쇠가 다 있어야 받는다");
  const e1 = M.exposureLines({ ...base, people: 3, direct_people: 0, knowledge: { count: 2, top: [{ name: "인사", n: 2 }] } });
  ok(e1.tone === "warn" && /3명이 원래 볼 수 없는 자료/.test(e1.head) && /그 가운데 0명은 이 에이전트에게 요청해/.test(e1.head), "X2 두 수를 늘 함께 — 바로 받는 사람 0명도 적는다", e1.head);
  ok(/약 300명/.test(M.exposureLines({ ...base, people: 300, direct_people: 7, capped: true }).head), "X2 상한이면 «약»");
  const e3 = M.exposureLines({ ...base, people: 2, direct_people: 1, projects: 4 });
  ok(e3.lines.includes("비공개 프로젝트 4개") && e3.lines.some((l) => /요청할 수 있는 사람.*줄이면 줄어요/.test(l)), "X3 비공개 프로젝트 줄 · 무엇이 수를 줄이는지 한 줄", e3.lines);
  eq([M.toolNeedsGrant("db_query", { db_sources: [] }), M.toolNeedsGrant("db_query", { db_sources: ["crm"] }), M.toolNeedsGrant("db_query", null), M.toolNeedsGrant("knowledge_search", { db_sources: [] })],
    ["관리자가 [권한]에서 데이터소스를 허용해야 써요", null, null, null], "X4 데이터 도구는 신원에 데이터소스가 없을 때만 표시");
  ok(/x\.kind === 'agent_change'/.test(UI) && /\/api\/ui\/record\/changes\/\$\{encodeURIComponent/.test(UI) && /node\.hidden = false/.test(UI) && /toolNeedsGrant\(r\.name, spec\.identity\)/.test(UI),
    "X5 화면 배선 — 판정 카드의 노출 · 노출 칸 숨김 풀기 · 손발 표시");
  {
    //  X8 «부를 수 있는 앱» — 사건이나 업무 요청을 보내는 앱도 고를 수 있어야 담당과 이어진다. 이미 허용한 앱은 목록에서 빠졌어도 남겨 허용을 풀 수 있게 한다.
    const app = (id, manifest, title = id + " 앱") => ({ id, title, manifest });
    const apps = [app("runs", { permissions: { ai_runs: true } }), app("tool", { permissions: { tools: ["app_ai_run"] } }), app("events", { provides: { events: [{ key: "a" }] } }),
      app("requests", { provides: { requests: [{ key: "b" }] } }), app("quiet", { provides: { events: [], requests: [] }, permissions: { tools: ["app_notify"] } }), app("bare", null), app("agent-record", { permissions: { ai_runs: true } })];
    eq(M.callingApps(apps, []).map((a) => a.id), ["runs", "tool", "events", "requests"], "X8 AI 실행 · 사건 · 업무 요청이 있는 앱만 고르게 한다(에이전트 앱 자신은 뺀다)");
    eq(M.callingApps(apps, [{ kind: "app", id: "quiet" }, { kind: "app", id: "gone" }, { kind: "member", id: "runs" }]).map((a) => a.title),
      ["runs 앱", "tool 앱", "events 앱", "requests 앱", "quiet 앱", "gone (지금 목록에 없는 앱)"], "X8 이미 허용한 앱은 보낼 일이 없거나 목록에 없어도 남긴다");
    eq(M.callingApps([], []), [], "X8 앱을 읽지 못하면 빈 목록이다");
    ok(/callingApps\(apps\?\.apps \?\? \[\], now\.requesters \?\? \[\]\)/.test(UI), "X8 설정 화면이 이 목록을 쓴다");
  }
  //  X7(#5827 2단계 R2) — 쓰기 범위가 바뀌는 변경안 카드도 노출을 읽는다 · 화면 저장이 리듬의 시간 상한을 지운다면 안 된다 · 타일은 «관리자가 판정»
  const duties = code(read("apps/builtin/agent-record/ui/duties.ts"));
  ok(/Array\.isArray\(dt\.patch\?\.writes\)/.test(UI) && /current\?\.timeout_min/.test(duties) &&
    /timeout_min: timeout\.value \? Number\(timeout\.value\) : null/.test(duties) && !/routines: routinesOf/.test(UI) &&
    /따로 골라요\. 바꾸면 관리자가 승인해요/.test(UI) && !/바꾸면 책임자가 판정해요/.test(UI),
    "X7 쓰기 범위 카드의 노출 · 리듬 시간 상한 지킴 · 관리자 판정 문구");
  //  X8(#5827 4단계 R1) — 기본 에이전트 카드는 만든 에이전트가 없어도 보인다 · 세션 수는 최근 7일 · 판정 카드는 대화에서 낸 사람을 보인다
  ok(/el\('div', \{\}, el\('div', \{ class: 'ag-cards' \}, base\)/.test(UI) && /최근 7일 이 에이전트로 일한 세션/.test(UI) && /님의 대화 세션/.test(UI) && !/지금 붙은 세션/.test(UI),
    "X8 기본 에이전트 카드 늘 · 세션 수 말 · 대화에서 낸 사람");
  //  X9(#6107) — 판정함 맨 위의 «관리자 세션의 바로 확정» 스위치: 관리자에게만 · 사람의 화면에서 그 주소로 켜고 끈다 · 판정함 머리 다음에 선다
  const sa = UI.slice(UI.indexOf("function sessionApplyCard("), UI.indexOf("function sessionApplyCard(") + 1600);
  ok(/if \(!hasScope\('admin'\)\) return null;/.test(sa) && /featureOn\('record_session_apply'\)/.test(sa) && /api\('\/api\/ui\/org\/record-session-apply', \{ method: 'POST'/.test(sa)
    && /enabled: !on/.test(sa) && /'승인 요청'[\s\S]{0,200}\)\)\),\s*sessionApplyCard\(redraw\),/.test(UI),
    "X9 관리자 세션의 바로 확정 스위치 — 관리자만 · 그 주소로 켜고 끔 · 판정함 머리 다음");
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
