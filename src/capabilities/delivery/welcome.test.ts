// 처음 설정(#/welcome)의 순수 판정 — 갈래 key · LLM 답 파싱 · 진행 스트림 읽기 · 자료 세기 (#1813).
// 사양·엣지 표: <스크래치패드>/spec-welcome.md — 표의 22행마다 최소 하나.
// red 입증은 mutation(신규 파일이라 '변경 전 코드'가 없다).
// 실행: npm run build && node dist/capabilities/delivery/welcome.test.js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drawerKey, tallySources, repeatedForms, normalizeProgress, PROGRESS_MAX_BYTES, welcomeFlowMarks, isSourceDrawer } from "./welcome.js";

let pass = 0, fail = 0;
// 실패해도 멈추지 않는다 — 어느 행이 빨간불인지 **전부** 봐야 red 입증이 된다.
const t = (name: string, fn: () => void): void => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`not ok  ${name}\n    ${(e as Error).message.split("\n")[0]}`); }
};

// 카테고리 key 규칙(categories.ts KEY_RE 와 같은 모양) — 여기서 만든 key 가 실제로 통과해야 한다.
const KEY_RE = /^[a-z0-9_-]{1,64}$/;

// ── 갈래 이름 → key ─────────────────────────────────────────────────────────

t("① 영문 이름은 슬러그로 떨어진다", () => {
  assert.equal(drawerKey("Weekly Report"), "weekly-report");
  assert.equal(drawerKey("  Contract & Quote  "), "contract-quote");
});

t("② 한글 이름도 key 를 얻고, 같은 이름은 늘 같은 key 다", () => {
  const a = drawerKey("회의록"), b = drawerKey("회의록");
  assert.equal(a, b);
  assert.ok(a.length > 0, "한글 이름이 빈 key 로 떨어지면 카테고리를 못 만든다");
});

t("③ 다른 한글 이름은 다른 key 를 얻는다 — 안 그러면 서랍이 서로를 덮는다", () => {
  assert.notEqual(drawerKey("회의록"), drawerKey("월간 보고"));
  assert.notEqual(drawerKey("계약·견적"), drawerKey("고객 인터뷰"));
});

t("④ 만들어진 key 는 카테고리 규칙을 통과한다", () => {
  for (const n of ["Weekly Report", "회의록", "표·수치", "그 밖의 자료", "A/B 테스트 결과", "   ", "!!!"]) {
    const k = drawerKey(n);
    assert.match(k, KEY_RE, `${n} → ${k}`);
  }
});

// ── 올린 자료 세기 ──────────────────────────────────────────────────────────

t("⑱ kind 로 가른다", () => {
  const out = tallySources([{ kind: "minutes" }, { kind: "minutes" }, { kind: "minutes" }]);
  assert.deepEqual(out.map((x) => [x.name, x.n]), [["회의록", 3]]);
});

t("⑲ kind 가 other 면 **확장자로 한 겹 더** 가른다 — 안 그러면 올린 파일이 전부 한 서랍이다", () => {
  const out = tallySources([
    { kind: "other", title: "매출.xlsx" }, { kind: "other", title: "실적.csv" },
    { kind: "other", title: "기획서.docx" },
  ]);
  const m = new Map(out.map((x) => [x.name, x.n]));
  assert.equal(m.get("표·수치"), 2, `표·수치가 안 갈렸다 — ${JSON.stringify(out)}`);
  assert.equal(m.get("문서"), 1);
  assert.equal(out.length, 2, "한 서랍으로 뭉치면 안 된다");
});

t("⑳ 확장자가 없거나 모르는 것이면 '그 밖의 자료'", () => {
  const out = tallySources([{ kind: "other", title: "README" }, { kind: "other", title: "x.qqqq" }, { kind: "other", title: null }]);
  assert.deepEqual(out.map((x) => [x.name, x.n]), [["그 밖의 자료", 3]]);
});

t("㉑ 많은 것부터, 같으면 이름순으로 정렬한다", () => {
  const out = tallySources([
    { kind: "other", title: "a.docx" }, { kind: "other", title: "b.docx" }, { kind: "other", title: "c.docx" },
    { kind: "other", title: "d.xlsx" },
    { kind: "email" },
  ]);
  assert.deepEqual(out.map((x) => x.name), ["문서", "메일", "표·수치"]);
  assert.equal(out[0]!.n, 3);
});

t("㉒ 올린 게 없으면 빈 배열", () => {
  assert.deepEqual(tallySources([]), []);
});


// ㉓ 실측에서 잡힌 것 — 온보딩 업로드는 kind='local_file' 로 들어온다(2026-08-26, 프리뷰에서 실제로 올려 봄).
//    'other' 만 확장자로 가르면 **올린 파일이 전부 한 서랍**이 된다. 파일류는 전부 확장자로 가른다.
t("㉓ 업로드는 kind=local_file 로 온다 — 이것도 확장자로 갈라야 한다", () => {
  const out = tallySources([
    { kind: "local_file", title: "주간회의_2026-08-4주.md" },
    { kind: "local_file", title: "월간_매출.csv" },
    { kind: "local_file", title: "매출.xlsx" },
  ]);
  const m = new Map(out.map((x) => [x.name, x.n]));
  assert.equal(m.get("표·수치"), 2, `local_file 이 확장자로 안 갈렸다 — ${JSON.stringify(out)}`);
  assert.equal(m.get("문서"), 1);
});

t("㉔ 모르는 kind 도 파일류로 보고 확장자로 가른다 — 새 kind 가 생겨도 한 서랍에 뭉치지 않는다", () => {
  const out = tallySources([{ kind: "brand_new_kind", title: "a.docx" }, { kind: "brand_new_kind", title: "b.csv" }]);
  assert.deepEqual(out.map((x) => x.name).sort(), ["문서", "표·수치"]);
});

t("㉕ 이름 있는 kind 는 그대로 둔다 — 확장자로 덮어쓰지 않는다", () => {
  const out = tallySources([{ kind: "slack", title: "무엇.csv" }, { kind: "email", title: "메일.docx" }]);
  assert.deepEqual(out.map((x) => x.name).sort(), ["메일", "슬랙"]);
});

// ── 같은 꼴 이름 찾기 ───────────────────────────────────────────────────────
//  이 판정이 곧 온보딩이 "같은 양식 문서가 여러 달치 있네요" 라고 말할 **근거**다.
//  근거 없이 말하면 그건 사람의 자료를 지어내는 것이다.

t("㉖ 날짜·번호만 다른 이름을 한 묶음으로 본다", () => {
  const g = repeatedForms(["주간회의_2026-08-1주.md", "주간회의_2026-08-2주.md", "주간회의_2026-08-3주.md"]);
  assert.equal(g.length, 1);
  assert.equal(g[0]!.names.length, 3);
});

t("㉗ 확장자가 달라도 같은 꼴이면 묶는다", () => {
  const g = repeatedForms(["월간보고 1.docx", "월간보고 2.pdf"]);
  assert.equal(g.length, 1);
  assert.equal(g[0]!.names.length, 2);
});

t("㉘ 하나뿐인 이름은 묶음이 아니다 — 근거가 없으면 말하지 않는다", () => {
  assert.deepEqual(repeatedForms(["계약서.pdf", "제안서.docx", "사진.png"]), []);
  assert.deepEqual(repeatedForms([]), []);
});

t("㉙ 숫자만 있는 이름은 '같은 양식 문서'가 아니다 — 1.pdf·2.pdf 를 그렇게 부르면 지어낸 관찰이다", () => {
  assert.deepEqual(repeatedForms(["1.pdf", "2.pdf", "3.pdf"]), []);
  assert.deepEqual(repeatedForms(["2026-08-01.png", "2026-08-02.png"]), []);
});

t("㉚ 구분자가 달라도(밑줄·하이픈·공백) 같은 꼴로 본다", () => {
  const g = repeatedForms(["매출_보고_1.xlsx", "매출-보고-2.xlsx", "매출 보고 3.xlsx"]);
  assert.equal(g.length, 1, JSON.stringify(g));
  assert.equal(g[0]!.names.length, 3);
});

t("㉛ 묶음이 여럿이면 큰 것부터", () => {
  const g = repeatedForms(["A 1.md", "A 2.md", "A 3.md", "B 1.md", "B 2.md"]);
  assert.deepEqual(g.map((x) => x.names.length), [3, 2]);
});

// ── 자격 리스 배선 ──────────────────────────────────────────────────────────
//  (#6237 2026-12-15 — 분석 문을 걷으며 그 문의 실행 배선을 재던 ㊱ · ㊲ 도 걷었다. 남은 둘은 조회의 AI 준비 판정이다.)
//  이 둘은 **소스를 읽어** 계약을 못박는다. 흔치 않은 형태지만 여기서는 그게 맞다:
//   리스가 안 붙어도 **아무 오류가 안 난다**(#1289 — 등록해도 영영 안 붙던 결함이 last_used_at
//   null 로만 드러났다). 격리 컨테이너에선 토큰 없이 띄우면 fast-fail 이 아니라 hang 이라(#1014·#1101)
//   증상은 "5분 뒤 무출력 사망"이다. 런타임 테스트로 잡으려면 DB·컨테이너·벤더 인증이 다 필요하다.
//   그래서 **부르는가·넘기는가**를 정적으로 잰다. 리팩터가 이 줄을 지우면 여기서 걸린다.
const SRC = readFileSync(new URL("./welcome.ts", import.meta.url).pathname.replace("/dist/", "/src/"), "utf8");

t("㉟ 판정 기준은 **로그인한 하네스**다 — setup-token 유무가 아니다", () => {
  // 매니지드에서 사람은 웹 터미널에서 CLI 를 띄워 로그인하고, 자격은 자기 프로필에 남는다.
  //  헤드리스는 그 프로필로 폴백한다(tasks.ts). 리스로만 판정하면 **이미 로그인한 사람을 막는다**.
  assert.match(SRC, /memberLoggedInHarnessesAny\(userId\)/,
    "프로필 로그인을 안 본다 — 웹 터미널에서 로그인한 사람이 «AI 안 이었음» 으로 막힌다");
  assert.match(SRC, /ai_ready: aiHarnesses\.length > 0/, "조회의 ai_ready 가 로그인 기준이 아니다");
  // 헤드리스로 못 돌리는 하네스를 세면 안 된다 — 로그인은 했는데 분석은 안 도는 자리가 생긴다.
  assert.match(SRC, /HEADLESS_KEYS\.includes\(k\)/, "헤드리스 규약을 아는 하네스로 거르지 않는다");
});

t("㊳ 자격 값은 응답에 절대 싣지 않는다", () => {
  // 리스 env 는 {CLAUDE_CODE_OAUTH_TOKEN: '<토큰>'} 이다 — 통째로 실으면 토큰 유출.
  assert.doesNotMatch(SRC, /(ai|lease)\w*:\s*env\b/, "리스 env 를 응답에 그대로 실었다");
  assert.doesNotMatch(SRC, /ai_env/, "자격 env 를 응답 필드로 열었다");
  // 하네스 **이름**은 비밀이 아니다 — 화면이 '무엇으로 도는지' 말하려면 필요하다.
  assert.match(SRC, /ai_harnesses: aiHarnesses/, "무엇으로 도는지 화면이 알 방법이 없다");
});

// ── 승인이 곧 스위치다 (#1881 L3 · #1813) ──────────────────────────────────
//  갈래(=위키 분류)를 만들어도 증류기가 꺼져 있으면 자료는 자료로만 남는다 — 빈 서랍이다.
//  local-preset 머리말이 "온보딩 승인 때 켠다"고 설계를 적어 뒀는데 정작 그 코드가 없었다(실측 2026-08-27).
//  코어는 정한 카테고리를 알리고(welcome.categories) 증류 앱이 켠다. 실제로 켜지는지는 distill-parity.pg-test 가 돌려 보고, 여기는 두 쪽의 배선을 소스에서 못박는다.
const APP = readFileSync(new URL("../../../apps/builtin/distill/server/app.ts", import.meta.url), "utf8");
const onCategories = APP.slice(APP.indexOf("async function onWelcomeCategories"), APP.indexOf("export const server"));
t("㊽ 갈래를 만들면 로컬 증류기를 켠다 — 안 켜면 위키가 빈 채로 남는다", () => {
  assert.match(SRC, /emitToApps\("welcome\.categories", \{[^}]*created: created\.length > 0/, "만든 갈래가 있는지를 앱에 알리지 않는다");
  assert.match(onCategories, /ensureLocalFilesDistiller\(\{ enable: true/,
    "승인 때 증류기를 켜지 않는다 — 올린 자료가 지식이 되지 않는다");
  assert.match(onCategories, /if \(created\) \{[\s\S]{0,200}ensureLocalFilesDistiller/,
    "갈래를 하나도 안 만든 사람에게도 켠다 — 승인한 적이 없는 사람이다");
});

t("㊾ 증류기 켜기가 실패해도 온보딩은 끝난다 — 마무리를 막지 않는다", () => {
  assert.match(SRC.slice(SRC.indexOf('emitToApps("welcome.categories"')).slice(0, 300), /\.catch\(/, "실패가 마무리를 통째로 깨뜨린다");
  const seg = onCategories.slice(onCategories.indexOf("ensureLocalFilesDistiller"));
  assert.match(seg.slice(0, 300), /catch/, "증류기를 못 켜면 레인 뼈대도 못 만든다");
});

// ── 하다 만 자리 저장 (#2207) ───────────────────────────────────────────────
//  엣지 표 「scene × state × 크기 → 저장값/거절」:
//   R1 정상            scene='role', state={...}        → {at, scene, state}
//   R2 scene 없음/빈값                                   → 400
//   R3 scene 이 이상한 모양(경로·스크립트·40자 초과)       → 400
//   R4 state 가 객체가 아님(문자열·배열·null)             → 400
//   R5 state 가 빈 객체                                  → 400  (저장할 진행이 없다)
//   R6 크기 초과                                         → 413
//   R7 at 은 **주어진 시각**을 쓴다(함수 안에서 시계를 읽지 않는다 — 순수)
//   R8 저장값은 입력과 **다른 객체**다(호출부가 나중에 손대도 저장한 것이 안 바뀐다)
const throws = (fn: () => unknown, status: number, why: string): void => {
  try { fn(); assert.fail(`거절하지 않았다 — ${why}`); }
  catch (e) {
    if ((e as Error).name === "AssertionError") throw e;
    assert.equal((e as { status?: number }).status, status, `${why} (문구: ${(e as Error).message})`);
  }
};

t("R1 정상 입력은 {at, scene, state} 로 떨어진다", () => {
  const out = normalizeProgress({ scene: "role", state: { name: "원준", stage: "company" } }, "2026-08-27T01:00:00Z");
  assert.deepEqual(out, { at: "2026-08-27T01:00:00Z", scene: "role", state: { name: "원준", stage: "company" } });
});

t("R2 scene 이 없으면 거절 — 어디로 되돌아갈지 모르는 저장은 저장이 아니다", () => {
  throws(() => normalizeProgress({ state: { a: 1 } }, "t"), 400, "scene 없음");
  throws(() => normalizeProgress({ scene: "   ", state: { a: 1 } }, "t"), 400, "scene 공백");
});

t("R3 scene 은 모양을 본다 — 경로·스크립트·긴 값은 거절", () => {
  throws(() => normalizeProgress({ scene: "../../etc", state: { a: 1 } }, "t"), 400, "경로");
  throws(() => normalizeProgress({ scene: "<script>", state: { a: 1 } }, "t"), 400, "스크립트");
  throws(() => normalizeProgress({ scene: "x".repeat(41), state: { a: 1 } }, "t"), 400, "41자");
  assert.equal(normalizeProgress({ scene: "x".repeat(40), state: { a: 1 } }, "t").scene, "x".repeat(40));
});

t("R4 state 는 객체여야 한다", () => {
  for (const bad of ["문자열", 42, null, undefined, [1, 2]]) {
    throws(() => normalizeProgress({ scene: "role", state: bad }, "t"), 400, `state=${JSON.stringify(bad)}`);
  }
});

t("R5 빈 객체는 저장할 진행이 아니다", () => {
  throws(() => normalizeProgress({ scene: "role", state: {} }, "t"), 400, "빈 객체");
});

t("R6 크기를 넘으면 413 — 조용히 자르지 않는다(잘린 JSON 은 못 이어 연다)", () => {
  const big = { notes: "가".repeat(PROGRESS_MAX_BYTES) };   // 한글은 UTF-8 3바이트라 확실히 넘는다
  throws(() => normalizeProgress({ scene: "role", state: big }, "t"), 413, "상한 초과");
  // 상한 아래는 통과한다 — 상한이 실사용을 막으면 안 된다(온보딩 답은 몇 줄이다).
  assert.ok(normalizeProgress({ scene: "role", state: { notes: "a".repeat(1000) } }, "t").state);
});

t("R7 at 은 준 시각을 그대로 쓴다 — 함수가 시계를 읽지 않는다(순수)", () => {
  assert.equal(normalizeProgress({ scene: "b1", state: { a: 1 } }, "2020-01-01T00:00:00Z").at, "2020-01-01T00:00:00Z");
});

t("R8 저장값은 입력과 다른 객체다 — 호출부가 나중에 손대도 저장한 것은 안 바뀐다", () => {
  const state: Record<string, unknown> = { a: 1 };
  const out = normalizeProgress({ scene: "b1", state }, "t");
  state.a = 999;
  assert.equal((out.state as { a: number }).a, 1);
});

// ── 끝나면 자리표를 걷는다 ──────────────────────────────────────────────────
t("R9 반영이 끝나면 하다 만 자리를 지운다 — 끝낸 사람에게 «이어서 하기» 가 남으면 안 된다", () => {
  assert.match(SRC, /setLivWelcomeProgress\(userId, null\)/,
    "완료 반영이 진행 자리표를 안 지운다 — 다음 로그인이 다시 온보딩으로 간다");
});

t("R10 끝낸 사람에게는 progress 를 내주지 않는다 — 옛 진행이 되살아나면 안 된다", () => {
  assert.match(SRC, /progress: done \? null :/,
    "GET 이 끝낸 사람에게도 진행을 내준다");
});

// ── (#5060) 처음 설정의 마지막 고름 → 정리 지시(2턴) 갈래 ─────────────────────────
//  F1 관리 권한 없음 → 갈래 없음(팀 카테고리를 세우지 않는다) · 올리기 표식은 남긴다
//  F2 [연결할게요] → connect(올린 파일과 무관)
//  F3 [나중에] + 올린 파일 + 서버 AI → files
//  F4 [나중에] + 올린 파일 + 서버 AI 없음 → 갈래 없음(새로 열 세션이 없다)
//  F5 [나중에] + 올린 파일 없음 → 갈래 없음
//  F6 모르는 값(next·upload) → 없는 것으로
const NOW = "2026-10-27T05:00:00.000Z";
t("F1 관리 권한이 없으면 갈래를 세우지 않는다 — 올리기 표식은 남긴다", () => {
  assert.deepEqual(welcomeFlowMarks({ admin: false, next: "connect", upload: "running", serverAi: true, now: NOW }),
    { flow: null, upload_started_at: NOW, upload_done_at: null });
});
t("F2 [연결할게요]는 connect", () => {
  assert.equal(welcomeFlowMarks({ admin: true, next: "connect", upload: undefined, serverAi: false, now: NOW }).flow, "connect");
  assert.deepEqual(welcomeFlowMarks({ admin: true, next: "connect", upload: "done", serverAi: true, now: NOW }),
    { flow: "connect", upload_started_at: NOW, upload_done_at: NOW });
});
t("F3~F5 [나중에 할게요]는 올린 파일과 서버 AI 가 둘 다 있을 때만 files", () => {
  assert.equal(welcomeFlowMarks({ admin: true, next: "later", upload: "running", serverAi: true, now: NOW }).flow, "files");
  assert.equal(welcomeFlowMarks({ admin: true, next: "later", upload: "running", serverAi: false, now: NOW }).flow, null);
  assert.equal(welcomeFlowMarks({ admin: true, next: "later", upload: undefined, serverAi: true, now: NOW }).flow, null);
});
t("F6 모르는 값은 없는 것으로 친다", () => {
  assert.deepEqual(welcomeFlowMarks({ admin: true, next: "yes", upload: "half", serverAi: true, now: NOW }),
    { flow: null, upload_started_at: null, upload_done_at: null });
});


// ── 출처·형식 갈래는 카테고리가 아니다 ─────────────────────────────────────────
//  S1 출처(슬랙·메일 …)·형식(이미지·문서 …)·나머지 칸(그 밖의 자료) → 출처 갈래
//  S2 회의 기록(회의록·회의 전사록)과 내용 이름 → 아니다(분석 프롬프트가 권하는 서랍이다)
//  S3 집계가 내는 이름은 회의 기록 말고 전부 출처 갈래다 — 자료 종류가 늘어도 집계 폴백이 카테고리를 만들지 않는다
//  S4 반영은 출처 갈래로 카테고리도 레인도 만들지 않는다(DB 가 필요해 소스 구조로 못박는다 — 위 W 행과 같은 선례)
t("S1 출처·형식·나머지 칸 이름은 출처 갈래다 — 앞뒤 공백도 같다", () => {
  for (const n of ["슬랙", "메일", "노션 문서", "드라이브 파일", "이미지", "문서", "표·수치", "그 밖의 자료", "  슬랙 "]) {
    assert.ok(isSourceDrawer(n), `${n} 을 내용 갈래로 봤다`);
  }
});
t("S2 회의 기록과 내용 이름은 출처 갈래가 아니다", () => {
  for (const n of ["회의록", "회의 전사록", "월간 보고", "계약·견적", "", "슬랙 운영 정책"]) {
    assert.ok(!isSourceDrawer(n), `${n} 을 출처 갈래로 봤다`);
  }
});
t("S3 집계가 붙이는 이름은 회의 기록 말고 전부 출처 갈래다", () => {
  const kinds = ["slack", "email", "discord", "notion_doc", "clickup_doc", "drive_file", "transcript", "minutes", "local_file", "other"];
  const exts = ["a.docx", "a.csv", "a.pptx", "a.png", "a.zip", "a.json", "a.qqqq", "README"];
  const names = tallySources([...kinds.map((kind) => ({ kind })), ...exts.map((title) => ({ kind: "local_file", title }))]).map((x) => x.name);
  for (const n of names) assert.equal(isSourceDrawer(n), n !== "회의록" && n !== "회의 전사록", n);
});
t("S4 반영은 출처 갈래로 카테고리도 레인도 만들지 않는다", () => {
  const apply = SRC.slice(SRC.indexOf('restRead("me_welcome_apply"'));
  const loop = apply.slice(apply.indexOf("for (const d of wanted)"), apply.indexOf("createCategory("));
  assert.match(loop, /if \(isSourceDrawer\(name\)\) \{ excluded\.push\(name\); continue; \}/, "카테고리를 만들기 전에 출처 갈래를 거르지 않는다");
  const lanes = apply.slice(apply.indexOf("const drawers = wanted"), apply.indexOf('emitToApps("welcome.categories"'));
  assert.match(lanes, /!isSourceDrawer\(n\)/, "레인 뼈대에 출처 갈래가 들어간다");
});
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
