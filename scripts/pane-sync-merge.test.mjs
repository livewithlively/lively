// #6256 곁칸 상태 기기 간 공유 — 맞추기의 순수 규칙(web/lib/pane-sync-merge.ts).
//
//  요청(상민님 2026-12-15): «세션 곁칸에 열린 앱들이랑 그 앱 안에서 열린 탭들(웹 앱 안에 열린 탭들 등)이 공유가 안 돼서
//   내 맥미니에서 열었던 게 맥북에는 안 보이고 그럼»
//  이 파일은 «항목마다 무엇을 고르나 · 무엇을 보내나 · 배치에서 무엇을 맞추고 무엇을 이 기기에 남기나 · 무엇을 거르나» 를 값으로 잰다.
//  서버 쪽 자는 src/v6/pane-state.test.ts(순수) · src/v6/pane-state-store.pg-test.mjs(실 Postgres), 화면 배선은 실제 QA 왕복으로 본다.
//
//  엣지 표 — 행마다 단언 하나 이상(행 이름이 곧 아래 check 의 머리):
//   합치기  M1 안 고친 항목은 서버 값 · M2 고친 항목은 이 창 값(곧 보냄) · M3 이 창이 지운 항목은 보낼 지우기 · M4 서버에서 지운 항목은 지운다
//          M5 이 창에서 새로 생긴 항목은 보낸다 · M6 이 창 값 = 서버 값이면 보낼 것 없음 · M7~M8 server: 서버가 이긴다(이 기기에만 있는 것은 지운다)
//          M9~M11 first: 합친다(둘 다 → 서버 · 이 기기에만 → 올림 · 서버에만 → 받음) · M12 first + 서버 빈 판 → 전부 올림
//          M13 객체 키 순서는 같은 값 · 배열 순서는 다른 값 · M14 새 기준판은 서버 값만
//          ★M15 first + 합칠 줄 아는 저장소(배치)에서 양쪽이 다르면 합친다 — 서버 순서 + 이 기기에만 있는 탭 뒤에 · 고정은 선 탭만 · 올리고 받는다
//          M16 first + 양쪽이 같으면 아무 일 없음 · M17 normal 에선 합치지 않는다(이 창이 안 고쳤으면 서버 값) · A2 기본 앱은 두 기기 것을 다 남긴다
//   보내기  P1 같으면 안 보냄 · P2 바뀜/새 것 set · P3 기준판에만 del · P4 기준판 비면 전부 set
//   배치    L1 flat 은 p:<숫자> · 넷(main side bottom pin) · 뷰어 탭 빼고 · L2 숫자 아닌 키 · 객체 아닌 배치는 안 실림
//          L3 build 는 이 기기의 act · 접힘 · last · seeded · 뷰어 탭(칸 끝 · 고정)을 지킨다 · L4 처음 받는 프로젝트는 기본(펴짐 · 아래 칸 닫힘)
//          ★L5 다른 세션을 보는 두 기기의 같은 탭 목록은 flat 이 같다 · ★L6 받은 직후 보낼 것이 없다(flat∘build 가 제자리)
//          L7 서버 배치에 섞여 온 뷰어 탭은 받을 때 거른다 · L8 서버에서 사라진 프로젝트는 build 에서도 빠진다
//   저장소  W1 이 기기의 http(s) 아닌 주소는 안 실리고 이 기기에 남는다 · W2 서버에서 온 javascript: 는 받지 않는다 · W3 http(s) 는 실린다
//          W4 키 자 위반은 안 실리고 남는다 · W5 켜 둔 탭 값 정리 · W6 지식 문서 키/값 · W7 기본 앱(빈 목록 = 항목 없음)
//   폭주    ST1 1분 30번 · 사람 손 없음 → 막음 · ST2 29번 → 안 막음(경계) · ST3 사람 손이 1분 안 → 안 막음 · ST4 1분보다 오래 전 → 안 막음
//  fail-first(2026-12-15, PANE_SYNC_SRC 로 돌연변이 판을 물려 열셋 전부 빨강 확인): 합치기가 늘 이 창 값(M1 외 15) · server 모드를 first 로(M7)
//   · first 모드를 server 로(M9~M11) · 배치에 뷰어 탭 실림(L1 · L5) · 받을 때 이 기기 뷰어 탭 버림(L3 · L6) · 주소 스킴 검사 없음(W2) · 폭주 경계 > (ST1)
//   · canon 이 키 순서를 봄(M13) · 지우기를 안 보냄(M3 · P3) · 못 맞추는 항목을 build 가 버림(W1) · 배치에 act 실림(L1) · 접힘을 덮음(L3 둘).
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const SRC = process.env.PANE_SYNC_SRC || path.join(root, "web/lib/pane-sync-merge.ts");
const out = mkdtempSync(path.join(tmpdir(), "pane-sync-merge-"));
execFileSync(path.join(root, "node_modules/typescript/bin/tsc"),
  [SRC, "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--rootDir", path.dirname(SRC)],
  { stdio: "inherit" });
const L = await import(path.join(out, path.basename(SRC).replace(/\.ts$/, ".js")));

let pass = 0, fail = 0;
const check = (cond, n, why = "기대와 다르다") => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — ${why}`); } };
const J = (v) => JSON.stringify(v);
const eq = (got, want, n) => check(J(got) === J(want), n, `기대 ${J(want)} · 실제 ${J(got)}`);
const baseOf = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, L.canon(v)]));

// ── 합치기 ────────────────────────────────────────────────────────────────────
{
  const base = baseOf({ a: "https://a.com/1" });
  const m = L.mergeEntries({ a: "https://a.com/1" }, { a: "https://a.com/2" }, base, "normal");
  eq(m.entries, { a: "https://a.com/2" }, "M1 안 고친 항목은 서버 값");
  eq(m.changed, ["a"], "M1 바뀐 항목으로 알린다");
  check(!m.pending, "M1 보낼 것이 없다");
}
{
  const base = baseOf({ a: "https://a.com/1" });
  const m = L.mergeEntries({ a: "https://a.com/mine" }, { a: "https://a.com/2" }, base, "normal");
  eq(m.entries, { a: "https://a.com/mine" }, "M2 이 창이 고친 항목은 이 창 값(서버의 옛 값으로 되돌리지 않는다)");
  check(m.pending, "M2 곧 보낸다(pending)");
  eq(m.changed, [], "M2 받은 것으로 알리지 않는다(화면이 바뀌지 않았다)");
  eq(m.base, { a: L.canon("https://a.com/2") }, "M2 기준판은 서버 값 — 다음 보내기에 이 창 값이 실린다");
}
{
  const base = baseOf({ a: "x", b: "y" });
  const m = L.mergeEntries({ b: "y" }, { a: "x", b: "y" }, base, "normal");
  check(!("a" in m.entries), "M3 이 창이 지운 항목은 서버 값으로 되살리지 않는다");
  check(m.pending, "M3 지우기를 보낸다");
  eq(L.planPush({ b: "y" }, m.base).del, ["a"], "M3 보내기는 del a");
}
{
  const base = baseOf({ a: "x", b: "y" });
  const m = L.mergeEntries({ a: "x", b: "y" }, { b: "y" }, base, "normal");
  eq(m.entries, { b: "y" }, "M4 서버에서 지운 항목은 이 기기에서도 지운다");
  eq(m.changed, ["a"], "M4 지운 것도 바뀐 항목");
  check(!m.pending, "M4 보낼 것이 없다");
}
{
  const m = L.mergeEntries({ n: "new" }, {}, {}, "normal");
  eq(m.entries, { n: "new" }, "M5 이 창에서 새로 생긴 항목은 남긴다");
  check(m.pending, "M5 보낸다");
}
{
  const base = baseOf({ a: "old" });
  const m = L.mergeEntries({ a: "same" }, { a: "same" }, base, "normal");
  check(!m.pending, "M6 이 창 값 = 서버 값이면 보낼 것이 없다");
  eq(m.changed, [], "M6 바뀐 것도 없다");
  eq(L.planPush({ a: "same" }, m.base), { set: {}, del: [] }, "M6 보내기 계획도 비었다");
}
{
  const m = L.mergeEntries({ mine: "x", both: "local" }, { both: "server" }, {}, "server");
  eq(m.entries, { both: "server" }, "M7·M8 server — 서버가 이긴다 · 이 기기에만 있는 항목은 지운다");
  eq([...m.changed].sort(), ["both", "mine"], "M7·M8 둘 다 바뀐 항목");
  check(!m.pending, "M7 server 모드는 올릴 것이 없다(다른 기기에서 지운 것이 되살아나 올라가지 않는다)");
}
{
  const m = L.mergeEntries({ mine: "x", both: "local" }, { both: "server", theirs: "t" }, {}, "first");
  eq(m.entries, { both: "server", theirs: "t", mine: "x" }, "M9~M11 first — 서버 순서 먼저, 이 기기에만 있는 것은 뒤");
  check(m.pending, "M9 이 기기에만 있는 항목은 올린다");
  eq([...m.changed].sort(), ["both", "theirs"], "M10·M11 서버가 이긴 항목 · 서버에서 받은 항목");
  eq(L.planPush(m.entries, m.base), { set: { mine: "x" }, del: [] }, "M9 보내기는 이 기기에만 있던 것 하나");
}
{
  const m = L.mergeEntries({ a: 1, b: 2 }, {}, {}, "first");
  eq(m.entries, { a: 1, b: 2 }, "M12 first + 서버 빈 판 — 이 기기 값 그대로");
  eq(L.planPush(m.entries, m.base), { set: { a: 1, b: 2 }, del: [] }, "M12 전부 올린다(첫 이관)");
}
{
  check(L.canon({ a: 1, b: { c: 2, d: 3 } }) === L.canon({ b: { d: 3, c: 2 }, a: 1 }), "M13 객체 키 순서는 같은 값(jsonb 가 다시 늘어놓는다)");
  check(L.canon(["a", "b"]) !== L.canon(["b", "a"]), "M13 배열 순서는 다른 값(탭 순서는 뜻이다)");
  const base = baseOf({ a: { x: 1, y: 2 } });
  const m = L.mergeEntries({ a: { y: 2, x: 1 } }, { a: { x: 1, y: 2 } }, base, "normal");
  check(!m.pending && !m.changed.length, "M13 키 순서만 다른 값은 고친 것도 바뀐 것도 아니다");
}
{
  const m = L.mergeEntries({ mine: 1, both: 2 }, { both: 3, theirs: 4 }, { both: L.canon(9) }, "normal");
  eq(m.base, { both: L.canon(3), theirs: L.canon(4) }, "M14 새 기준판은 서버에 있는 항목만, 서버 값으로");
}

{
  const U = L.PANE_ADAPTERS.layout.unite;
  const srv = { main: ["sessions"], side: ["console", "files", "web", "web#2"], bottom: [], pin: ["web#2"] };
  const mine = { main: ["sessions"], side: ["console", "files", "timeline", "web"], bottom: ["notes"], pin: ["timeline", "web#9"] };
  const m = L.mergeEntries({ "p:7": mine }, { "p:7": srv }, {}, "first", U);
  eq(m.entries["p:7"], { main: ["sessions"], side: ["console", "files", "web", "web#2", "timeline"], bottom: ["notes"], pin: ["web#2", "timeline"] },
    "★M15 first 에서 배치가 다르면 합친다 — 서버 순서 + 이 기기에만 있는 탭(timeline · notes)을 뒤에 · 고정은 선 탭만(web#9 는 없는 탭)");
  check(m.pending && m.changed.includes("p:7"), "★M15 합친 값은 서버와 달라 올리고, 이 기기와 달라 받은 것으로 알린다");
  const same = L.mergeEntries({ "p:7": srv }, { "p:7": srv }, {}, "first", U);
  check(!same.pending && !same.changed.length && J(same.entries) === J({ "p:7": srv }), "M16 first 에서 양쪽이 같으면 아무 일 없다");
  const norm = L.mergeEntries({ "p:7": mine }, { "p:7": srv }, baseOf({ "p:7": mine }), "normal", U);
  eq(norm.entries["p:7"], srv, "M17 normal 에선 합치지 않는다 — 이 창이 안 고친 항목은 서버 값(닫은 탭이 되살아나지 않게)");
  const AP = L.PANE_ADAPTERS.apps;
  const a = L.mergeEntries(AP.flat(["web", "timeline"]), AP.flat(["files", "web"]), {}, "first", AP.unite);
  eq(AP.build(a.entries, null), ["files", "web", "timeline"], "A2 기본 앱 — 처음 맞출 때 두 기기에서 더한 것을 다 남긴다(서버 것 먼저)");
}

// ── 보내기 ────────────────────────────────────────────────────────────────────
{
  const base = baseOf({ same: 1, changed: 2, gone: 3 });
  const p = L.planPush({ same: 1, changed: 20, fresh: 5 }, base);
  check(!("same" in p.set), "P1 기준판과 같은 항목은 안 보낸다");
  eq(p.set, { changed: 20, fresh: 5 }, "P2 바뀐 · 새 항목은 set");
  eq(p.del, ["gone"], "P3 기준판에만 있는 항목은 del");
  eq(L.planPush({ a: 1 }, {}), { set: { a: 1 }, del: [] }, "P4 기준판이 비면 전부 set");
}

// ── 배치 ──────────────────────────────────────────────────────────────────────
const LA = L.PANE_ADAPTERS.layout;
const layA = { main: ["sessions"], side: ["console", "tasks", "files", "knowledge", "web", "editor", "editor#2"], bottom: ["timeline"],
  act: { main: "sessions", side: "editor#2", bottom: "timeline" }, sideOn: true, bottomOn: true, pin: ["web", "editor"] };
{
  const f = LA.flat({ last: layA, seeded: { tasks: 1 }, p: { 7: layA, abc: layA, 8: "nope" } });
  eq(Object.keys(f), ["p:7"], "L1·L2 p:<숫자> 항목만(숫자 아닌 키 · 객체 아닌 배치 · last · seeded 는 안 실림)");
  eq(f["p:7"], { main: ["sessions"], side: ["console", "tasks", "files", "knowledge", "web"], bottom: ["timeline"], pin: ["web"] },
    "L1 넷만 · 뷰어 탭(editor · editor#2) 빼고 · act · 접힘 안 실림");
}
{
  const shared = { main: ["sessions"], side: ["console", "files", "web", "web#2"], bottom: [], pin: ["web#2"] };
  const prev = { last: layA, seeded: { tasks: 1 }, p: { 7: layA } };
  const b = LA.build({ "p:7": shared }, prev);
  eq(b.last, layA, "L3 last 는 이 기기 것");
  eq(b.seeded, { tasks: 1 }, "L3 seeded 는 이 기기 것");
  eq(b.p[7].act, layA.act, "L3 켜진 탭은 이 기기 것");
  check(b.p[7].sideOn === true && b.p[7].bottomOn === true, "L3 접힘은 이 기기 것");
  const folded = LA.build({ "p:7": shared }, { p: { 7: { ...layA, sideOn: false, bottomOn: false } } }).p[7];
  check(folded.sideOn === false && folded.bottomOn === false, "L3 접어 둔 곁칸 · 닫아 둔 아래 칸도 이 기기 것(다른 기기가 편 것으로 펴지지 않는다)");
  eq(b.p[7].side, ["console", "files", "web", "web#2", "editor", "editor#2"], "L3 탭 목록은 서버 순서 + 이 기기 뷰어 탭은 그 칸 끝");
  eq(b.p[7].pin, ["web#2", "editor"], "L3 고정도 서버 것 + 이 기기 뷰어 고정");
  eq(b.p[7].bottom, [], "L3 아래 칸도 서버 것(이 기기의 timeline 은 뷰어가 아니라 서버를 따른다)");
  const fresh = LA.build({ "p:9": shared }, prev).p[9];
  check(fresh.sideOn === true && fresh.bottomOn === false, "L4 처음 받는 프로젝트 — 곁칸 펴짐 · 아래 칸 닫힘");
  eq(fresh.act, { main: "sessions", side: null, bottom: null }, "L4 처음 받는 프로젝트 — 켜진 탭은 기본(첫 탭)");
  eq(LA.build({}, prev).p, {}, "L8 서버에서 사라진 프로젝트는 build 에서도 빠진다");
}
{
  //  같은 프로젝트를 두 기기가 서로 다른 세션으로 본다 — 탭 목록(뷰어 빼고)은 같고, 뷰어 · 켜진 탭 · 접힘은 다르다.
  const onMini = { ...layA, side: ["console", "files", "web", "editor"], act: { main: "sessions", side: "editor", bottom: null }, sideOn: true, bottomOn: false, pin: [] };
  const onBook = { ...layA, side: ["console", "files", "web", "editor#3", "editor#4"], act: { main: "sessions", side: "web", bottom: null }, sideOn: false, bottomOn: true, pin: ["editor#3"] };
  eq(LA.flat({ p: { 7: onMini } }), LA.flat({ p: { 7: onBook } }), "★L5 다른 세션을 보는 두 기기의 같은 탭 목록은 flat 이 같다(서로 보낼 것이 없다)");
  const x = { last: onBook, p: { 7: onBook, 8: layA } };
  const back = LA.flat(LA.build(LA.flat(x), x));
  eq(back, LA.flat(x), "★L6 받은 직후 보낼 것이 없다(flat∘build 가 제자리)");
  //  맥북(x)이 맥미니의 판(p:7 은 맥미니 세션의 배치 · p:8 은 같다)을 받는다 — 합치고 · 적고 · 다시 재면 보낼 것이 없어야 한다.
  const server = LA.flat({ p: { 7: { ...onMini, side: ["console", "files", "web", "web#2", "editor"] }, 8: layA } });
  const m = L.mergeEntries(LA.flat(x), server, baseOf(LA.flat(x)), "normal");
  const written = LA.build(m.entries, x);
  eq(written.p[7].side, ["console", "files", "web", "web#2", "editor#3", "editor#4"], "★L6 받은 탭(web#2)이 서고 이 기기 뷰어 탭(editor#3 · #4)은 남는다");
  eq(L.planPush(LA.flat(written), m.base), { set: {}, del: [] }, "★L6 받아 적은 뒤 다시 보낼 것이 없다(되받아 보내는 고리가 없다)");
}
{
  const fromOld = { "p:7": { main: ["sessions"], side: ["console", "editor", "web"], bottom: [], pin: ["editor"] } };
  const got = LA.flat(LA.build(fromOld, null));
  eq(got["p:7"], { main: ["sessions"], side: ["console", "web"], bottom: [], pin: [] }, "L7 서버 배치에 섞여 온 뷰어 탭은 받을 때 거른다");
}

// ── 키 → 값 저장소 · 웹 주소 ───────────────────────────────────────────────────
{
  const W = L.PANE_ADAPTERS.web;
  const local = { "box-a": "https://a.com/", "box-a#2": "chrome-error://chromewebdata/", "box-b": "javascript:alert(1)", "bad key": "https://b.com/" };
  eq(W.flat(local), { "box-a": "https://a.com/" }, "W1·W3·W4 http(s) · 성한 키만 실린다");
  const built = W.build({ "box-a": "https://a.com/new" }, local);
  eq(built, { "box-a#2": "chrome-error://chromewebdata/", "box-b": "javascript:alert(1)", "bad key": "https://b.com/", "box-a": "https://a.com/new" },
    "W1·W4 못 맞추는 항목은 이 기기에 남는다(앞에) · 맞춘 항목은 서버 값");
  eq(W.flat(W.build({ s1: "javascript:alert(document.cookie)", s2: "https://ok.example/" }, null)), { s2: "https://ok.example/" },
    "W2 ★서버에서 온 javascript: 주소는 받지 않는다(받는 길 = flat(build(서버)))");
  check(L.safeWebUrl("JAVASCRIPT:alert(1)") === "" && L.safeWebUrl(" https://a.com") === "" && L.safeWebUrl("https://a.com/") === "https://a.com/",
    "W2 safeWebUrl — 대문자 스킴 · 앞 공백도 거른다");
  const A = L.PANE_ADAPTERS.act;
  eq(A.flat({ s1: { side: "web#2", foo: 1, main: 5 }, s2: { foo: "x" }, s3: "web" }), { s1: { side: "web#2" } }, "W5 켜 둔 탭 — main · side · bottom 문자열만");
  const K = L.PANE_ADAPTERS.kdoc;
  eq(K.flat({ "7:kdoc#2": { n: "doc-a", t: "제목", z: 1 }, "7:kdoc": { t: "제목만" }, "x:kdoc": { n: "d" } }), { "7:kdoc#2": { n: "doc-a", t: "제목" } },
    "W6 지식 문서 — 키 <숫자>:<탭> · n 필수");
  const AP = L.PANE_ADAPTERS.apps;
  eq(AP.flat([]), {}, "W7 기본 앱 — 빈 목록은 항목 없음(서버에서 지운다)");
  eq(AP.flat(["web", "web", "timeline"]), { list: ["web", "timeline"] }, "W7 기본 앱 — 겹침 접고 list 하나");
  eq(AP.build({}, ["web"]), [], "W7 서버에 없으면 빈 목록");
}

// ── 폭주 막이 ──────────────────────────────────────────────────────────────────
{
  const now = 1_000_000;
  const times = (n, ago = 1_000) => Array.from({ length: n }, (_, i) => now - ago - i * 100);
  check(L.pushStorm(times(30), now, now - 61_000) === true, "ST1 1분 안 30번 · 사람 손 1분 넘게 없음 → 막는다");
  check(L.pushStorm(times(29), now, now - 61_000) === false, "ST2 29번이면 안 막는다(경계)");
  check(L.pushStorm(times(30), now, now - 5_000) === false, "ST3 사람 손이 1분 안에 있으면 안 막는다");
  check(L.pushStorm(times(30, 61_000), now, now - 120_000) === false, "ST4 30번이 1분보다 오래 전이면 안 막는다");
}

console.log(`\n${pass} 통과 · ${fail} 실패`);
if (fail) process.exit(1);
