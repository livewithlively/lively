// 세션 완전 삭제 확인창의 잣대(web/lib/purge-pick.ts) + 배선 — 값으로 지킨다 (#6549, 원준 2026-12-18 «마이크 방식 + 3판 시안»).
//
//  화면이 지켜야 하는 약속:
//   ① 아무것도 체크하지 않은 채 연다. 그대로 누르면 대화 기록만 지운다(단추 «대화 기록만 삭제», 서버 선택은 전부 빈 목록).
//   ② 종류 줄 체크칸은 세 상태(모두 · 일부 · 없음). 누르면 그 종류에서 고를 수 있는 것을 모두 켜거나 끈다.
//   ③ 고를 수 없는 항목은 회색 줄 + 짧은 이유. 규칙 B · 다른 세션 · ClickUp 미러 · 남는 지식이 쓰는 자료.
//   ④ 단추 글자는 고른 항목 수를 따른다. 첫 줄 문장은 고를 수 있는 지식 · 프로젝트 · 폴더 수만 센다.
//  배선(W*)은 «화면이 이 잣대를 실제로 쓰고, 옛 기본 체크 · 남는 것 칸 · 대화 기록만 지우기 단추가 없다» 를 소스로 확인한다.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0;
const ok = (cond, what) => { assert.ok(cond, what); pass++; };
const eq = (got, want, what) => { assert.deepEqual(got, want, what); pass++; };

const P = await import(join(root, "public/app/lib/purge-pick.js"));
const {
  buildPurgeGroups, groupLabel, leadText, buttonText, pickedCount, groupState, allState, toggleGroup, toggleAll, toggleRow,
  rowEnabled, rowNote, choiceFor, headTitle, headSub, whenText, WHY,
} = P;

const at = (h, m) => new Date(2026, 11, 17, h, m).toISOString();
// 시안 01장과 같은 세션 — 만든 지식 넷(하나는 세션이 끝난 뒤 수정됨) · 고친 지식 하나 · 프로젝트 하나 · 작업 기록 열둘.
const fpA = {
  tmux_session_id: "box-a-00000001",
  knowledge_created: [
    { name: "k-wau", title: "주간 활성 사용자 지표 정의" },
    { name: "k-q", title: "대시보드 쿼리 모음" },
    { name: "k-check", title: "지표 점검 절차" },
    { name: "k-minutes", title: "지표 회의록 정리", touched_after: true },
  ],
  knowledge_edited: [{ name: "k-gloss", title: "팀 지표 용어집" }],
  projects: [{ id: 501, name: "주간 지표 대시보드", created_here: true, other_sessions: 0, has_folder: true, task_count: 3, external: false }],
  sources: [], tasks: [], categories: [],
  activities: 12,
  activity_list: Array.from({ length: 12 }, (_, i) => ({ id: 900 + i, title: `기록 ${i}`, at: at(14 + Math.floor(i / 4), (i * 7) % 60) })),
};
const one = buildPurgeGroups([{ sid: "sid-a", label: "주간 지표 정리", fp: fpA }]);
const none = new Set();

// ── ① 처음 열었을 때 ─────────────────────────────────────────────────────────
eq(one.map((g) => g.kind), ["kc", "ke", "pj", "ac"], "P1 종류 순서 = 만든 지식 · 고친 지식 · 만든 프로젝트 · 작업 기록");
eq(one.map((g) => groupLabel(g)), ["만든 지식 3건 삭제", "고친 지식 1건 이전으로 되돌리기", "만든 프로젝트 1건 삭제", "작업 기록 12건 삭제"],
  "P1b 종류 줄 라벨 · N 은 고를 수 있는 것만");
eq(buttonText(pickedCount(one, none)), "대화 기록만 삭제", "P2 아무것도 안 고르면 단추는 «대화 기록만 삭제»");
const c0 = choiceFor(fpA, one, none);
eq(c0, { log: true, knowledge: [], revert: [], projects: [], sources: [], tasks: [], categories: [], activities: [] },
  "P2b 아무것도 안 고르면 서버에 대화 기록만 보낸다");
eq(allState(one, none), "none", "P2c 전체 선택은 꺼진 채");
eq(leadText(one, { logs: 1, sessions: 1 }), {
  l1: "대화 기록을 삭제합니다. 되돌릴 수 없습니다.",
  l2: "이 세션이 만든 것 중 지식 3건, 프로젝트 1건, 폴더 1개는 체크하면 함께 삭제합니다.",
}, "P3 첫 두 줄(시안 01장 그대로)");
const pjRow = one.find((g) => g.kind === "pj").rows[0];
eq([pjRow.sub, pjRow.href], ["태스크 3건과 폴더 포함", "#/p/501"], "P3b 프로젝트 줄 보조 글 · 열기 주소");
const acRow = one.find((g) => g.kind === "ac").rows[0];
eq([acRow.href, acRow.sub], [null, whenText(fpA.activity_list[0].at)], "P3c 작업 기록은 [열기] 없이 시각");
eq(whenText(at(17, 5)), "12월 17일 17:05", "P3d 시각 꼴");
eq(one.find((g) => g.kind === "kc").rows[0].href, "#/k/k-wau", "P3e 지식 열기 주소");

// ── ② 세 상태 ───────────────────────────────────────────────────────────────
const kc = one.find((g) => g.kind === "kc");
let ck = toggleRow(one, "kc:k-wau", none);
ck = toggleRow(one, "kc:k-q", ck);
eq(groupState(kc, ck), "some", "P4 일부만 고르면 가로줄(some)");
eq(allState(one, ck), "some", "P4b 전체 선택도 일부");
ck = toggleGroup(one, "kc", ck);
eq(groupState(kc, ck), "all", "P4c 일부에서 종류 줄을 누르면 모두");
ok(!ck.has("kc:k-minutes"), "P4d 고를 수 없는 줄은 종류 줄로도 켜지지 않는다");
ck = toggleGroup(one, "kc", ck);
eq(groupState(kc, ck), "none", "P4e 모두에서 누르면 없음");
const all = toggleAll(one, none);
eq(allState(one, all), "all", "P4f 전체 선택");
eq(pickedCount(one, all), 3 + 1 + 1 + 12, "P4g 전체 선택 수 = 고를 수 있는 줄 수");
eq(allState(one, toggleAll(one, all)), "none", "P4h 다시 누르면 전부 해제");

// ── ③ 고를 수 없는 줄 ────────────────────────────────────────────────────────
const locked = kc.rows.find((r) => r.key === "kc:k-minutes");
eq([rowEnabled(locked, none), rowNote(locked, none)], [false, "세션이 끝난 뒤 수정됨"], "P5 규칙 B 회색 줄 + 이유");
eq(toggleRow(one, "kc:k-minutes", none).size, 0, "P5b 회색 줄은 눌러도 안 켜진다");
const fpLock = {
  ...fpA, knowledge_created: [{ name: "k-x", title: "남이 고친 문서", others_during: true }], knowledge_edited: [],
  projects: [
    { id: 601, name: "지표 개선 요청", created_here: true, other_sessions: 0, external: true },
    { id: 602, name: "고객 인터뷰 정리", created_here: true, other_sessions: 2 },
    { id: 603, name: "남의 프로젝트", created_here: false },
  ],
  activity_list: [],
};
const gl = buildPurgeGroups([{ sid: "sid-l", label: "x", fp: fpLock }]);
eq(gl.find((g) => g.kind === "kc").rows.map((r) => r.lockedWhy), ["다른 사람이 수정함"], "P5c 창 안에 다른 사람이 손댄 지식");
eq(gl.find((g) => g.kind === "pj").rows.map((r) => [r.label, r.lockedWhy]),
  [["지표 개선 요청", "ClickUp과 연결됨"], ["고객 인터뷰 정리", "다른 세션 2개가 사용 중"]],
  "P5d ClickUp 미러 · 다른 세션이 쓰는 프로젝트는 회색 · 만들지 않은 프로젝트는 줄 자체가 없다");
eq(gl.map((g) => groupLabel(g)), ["만든 지식", "만든 프로젝트"], "P5e 고를 것이 없는 종류는 이름만");
eq(leadText(gl, { logs: 1, sessions: 1 }).l2, null, "P5f 고를 것이 하나도 없으면 둘째 줄을 뺀다");

// ── ④ 단추 글 · 시안 02장 ─────────────────────────────────────────────────────
let s2 = new Set(["kc:k-wau", "kc:k-q", "pj:501"]);
for (const a of fpA.activity_list.slice(0, 10)) s2.add("ac:" + a.id);
eq(buttonText(pickedCount(one, s2)), "대화 기록과 13건 삭제", "P6 지식 2 + 프로젝트 1 + 작업 기록 10 = 13건");
eq(groupState(one.find((g) => g.kind === "ac"), s2), "some", "P6b 작업 기록 일부");
const c2 = choiceFor(fpA, one, s2);
eq([c2.knowledge, c2.projects, c2.activities.length, c2.revert], [["k-wau", "k-q"], [501], 10, []], "P6c 고른 줄만 서버 선택으로");

// ── 자료: 남는 지식이 쓰는 자료 ───────────────────────────────────────────────
const fpS = {
  ...fpA, knowledge_edited: [], projects: [], activity_list: [],
  knowledge_created: [{ name: "k1", title: "일" }, { name: "k2", title: "이" }, { name: "k3", title: "삼", touched_after: true }],
  sources: [
    { id: 71, title: "둘에 붙은 자료", kind: "other", linked: true, knowledge_names: ["k1", "k2"] },
    { id: 72, title: "남는 지식에 붙은 자료", kind: "other", linked: true, knowledge_names: ["k3"] },
    { id: 73, title: "안 붙은 자료", kind: "other", linked: false, knowledge_names: [] },
  ],
};
const gs = buildPurgeGroups([{ sid: "sid-s", label: "s", fp: fpS }]);
const src = gs.find((g) => g.kind === "src");
eq(groupLabel(src), "올린 자료 2건 삭제", "P7 자료 종류 줄(늘 막힌 72 는 세지 않는다)");
const r71 = src.rows.find((r) => r.key === "src:71");
let cs = toggleRow(gs, "kc:k1", none);
eq([rowEnabled(r71, cs), rowNote(r71, cs)], [false, WHY.keptKnowledge], "P7b 붙은 지식 하나만 고르면 그 자료는 못 고른다");
eq(toggleRow(gs, "src:71", cs).has("src:71"), false, "P7c 눌러도 안 켜진다");
cs = toggleRow(gs, "kc:k2", cs);
ok(rowEnabled(r71, cs), "P7d 붙은 지식을 모두 고르면 고를 수 있다");
ok(!cs.has("src:71"), "P7e 고를 수 있게 돼도 저절로 켜지지는 않는다");
cs = toggleRow(gs, "src:71", cs);
ok(cs.has("src:71"), "P7f 그다음 고를 수 있다");
cs = toggleRow(gs, "kc:k2", cs);
ok(!cs.has("src:71"), "P7g 붙은 지식 체크를 풀면 자료 체크도 풀린다");
eq(src.rows.find((r) => r.key === "src:72").lockedWhy, WHY.keptKnowledge, "P7h 고를 수 없는 지식에 붙은 자료는 늘 회색");
ok(rowEnabled(src.rows.find((r) => r.key === "src:73"), none), "P7i 안 붙은 자료는 바로 고를 수 있다");
const csAll = toggleAll(gs, none);
ok(csAll.has("src:71") && csAll.has("src:73") && !csAll.has("src:72"), "P7j 전체 선택은 지식을 먼저 켜고 자료까지 켠다");
eq(choiceFor(fpS, gs, csAll).sources, [71, 73], "P7k 서버로 가는 자료");

// ── 여러 세션 · 시안 03장 ─────────────────────────────────────────────────────
const fpB = { ...fpA, knowledge_created: [{ name: "kb", title: "가격표 초안" }], knowledge_edited: [], projects: [],
  activity_list: [{ id: 1001, title: "가격표 초안 작성", at: at(15, 0) }] };
const fpC = { ...fpA, knowledge_created: [{ name: "kb", title: "가격표 초안" }, { name: "kc2", title: "질문지" }], knowledge_edited: [], projects: [],
  activity_list: [{ id: 1002, title: "질문지 초안 작성", at: at(16, 0) }] };
const many = buildPurgeGroups([{ sid: "b", label: "가격 개편 논의", fp: fpB }, { sid: "c", label: "온보딩 인터뷰", fp: fpC }]);
eq(many.find((g) => g.kind === "kc").rows.map((r) => [r.label, r.sub]), [["가격표 초안", "가격 개편 논의"], ["질문지", "온보딩 인터뷰"]],
  "P8 여럿이면 보조 글은 만든 세션 이름 · 겹친 지식은 한 줄");
eq(many.find((g) => g.kind === "ac").rows.map((r) => r.sub), ["가격 개편 논의", "온보딩 인터뷰"], "P8b 작업 기록도 세션 이름");
eq(headTitle(4), "세션 4개 완전 삭제", "P8c 제목");
eq(headTitle(1), "세션 완전 삭제", "P8d 하나일 때 제목");
eq(headSub(["온보딩 인터뷰", "가격 개편 논의", "로그인 오류 확인", "주간 회의 준비"]), "온보딩 인터뷰, 가격 개편 논의 외 2개", "P8e 부제");
eq(leadText(many, { logs: 4, sessions: 4 }), {
  l1: "대화 기록 4개를 삭제합니다. 되돌릴 수 없습니다.",
  l2: "이 세션들이 만든 것 중 지식 2건은 체크하면 함께 삭제합니다.",
}, "P8f 여럿일 때 첫 두 줄");
const sm = new Set(["kc:kb", "ac:1002"]);
eq([choiceFor(fpB, many, sm).knowledge, choiceFor(fpB, many, sm).activities], [["kb"], []], "P8g 세션 B 선택");
eq([choiceFor(fpC, many, sm).knowledge, choiceFor(fpC, many, sm).activities], [["kb"], [1002]], "P8h 세션 C 선택(제 작업 기록만)");
eq(buttonText(0, true), "프로젝트와 대화 기록 삭제", "P8i 프로젝트를 함께 지우는 창");

// ── 화면 글 금지 표현(지식 ui-design-no-ai-tone-checklist) ───────────────────────────────
const texts = [
  ...[one, gl, gs, many].flatMap((gg) => gg.map((g) => groupLabel(g))),
  ...Object.values(WHY).map((v) => (typeof v === "function" ? v(2) : v)),
  ...[leadText(one, { logs: 1, sessions: 1 }), leadText(many, { logs: 4, sessions: 4 }), leadText(one, { logs: 2, sessions: 3, projects: 1 })]
    .flatMap((x) => [x.l1, x.l2 || ""]),
  buttonText(0), buttonText(3), buttonText(0, true), buttonText(2, true), headTitle(2, 1),
];
const sa = read("web/session-actions.ts");
const sec = sa.slice(sa.indexOf("function purgeNotes("), sa.indexOf("export async function confirmSessionPurge("))
  + sa.slice(sa.indexOf("export function purgedToast("), sa.indexOf("// ── 초대받은 세션에서 나가기"));
for (const m of sec.matchAll(/'([^'\n]*[가-힣][^'\n]*)'|`([^`\n]*[가-힣][^`\n]*)`/g)) texts.push((m[1] || m[2]).replace(/\$\{[^}]*\}/g, 'N'));
for (const t of texts) ok(!/[«»—→›]/.test(t) && !/요\./.test(t) && !/\(/.test(t), `F1 금지 표현 없음: ${t}`);

// ── 배선 ───────────────────────────────────────────────────────────────────
ok(!/box\.checked = true/.test(sa), "W1 기본 체크(옛 결정 ②)가 없다");
ok(!sa.includes("결과물은 남기고 대화 기록만 지우기") && !sa.includes("KEPT_FILES"), "W2 대화 기록만 지우기 단추 · 작업 폴더 줄을 없앴다");
ok(!sa.includes("sess-purge-keep") && !sa.includes("남는 것 ·"), "W3 아래쪽 「남는 것」 칸을 없앴다");
ok(/from '\.\/lib\/purge-pick\.js'/.test(sa) && /buildPurgeGroups\(/.test(sa) && /choiceFor\(/.test(sa), "W4 확인창이 잣대를 쓴다");
ok(!/ov-confirm/.test(sa.slice(sa.indexOf("function purgeDialog("), sa.indexOf("function purgeNotes("))), "W5 옛 .ov-confirm 모양을 쓰지 않는다");
const css = read("public/styles/40-v2.css");
ok(/\.spg \{[^}]*border-radius: 16px/.test(css) && /\.spg \{[^}]*max-height: min\(640px/.test(css), "W6 둥근 16 · 높이 상한 640");
ok(/\.spg-f \.btn \{[^}]*height: 36px/.test(css), "W7 단추 높이 36");
ok(/\.spg-del/.test(read("public/styles/90-dark.css")), "W8 다크 위험 단추 보정");
const routes = read("src/sessions/session-log-routes.ts");
ok(/!p\.external/.test(routes) && /sourcePurgeable\(/.test(routes), "W9 서버도 ClickUp 미러 · 남는 지식 자료를 거른다");

console.log(`purge-pick: ${pass} passed`);
