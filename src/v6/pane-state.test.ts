// 곁칸 상태 저장소(#6256) — 서버가 무엇을 받고 무엇을 버리나(순수 규칙) + 화면과의 짝(seam).
//  실행: npm run build && node dist/v6/pane-state.test.js
//  DB 가 하는 일(항목 upsert · 삭제 · 상한으로 접기 · 멤버 격리 · 읽을 때 거르기)은 pane-state-store.pg-test.mjs 가 실제 Postgres 로 잰다.
//  사양 · 엣지 표: 프로젝트 #6256 (요청 — 곁칸에 열린 앱 · 탭이 기기 간에 공유돼야 한다).
//
// ── 엣지 표(행마다 단언 하나 이상) ────────────────────────────────────────────────────
//  S1 허용목록 밖 저장소는 버리고 센다                                   S2 ★웹 주소는 http(s) 만 — javascript: · data: · 앞 공백 · 4096자 초과는 버린다
//  S3 배치 키는 p:<숫자> · last · seeded 만, 값은 객체 · 16000자 안      S4 켜 둔 탭은 main · side · bottom 의 문자열만 남기고, 남는 게 없으면 버린다
//  S5 지식 문서 키 <숫자>:<탭 열쇠> · 값은 n 필수                       S6 뷰어 목록은 문자열 배열(겹침 접기 · 100개까지) · 뷰어 파일은 2048자 안 한 줄
//  S7 기본 앱은 키 list 하나                                            S8 지우기: 키 모양이 틀리면 센다 · 같은 항목이 set 에도 있으면 set 이 이긴다
//  S9 키에 공백 · 제어문자 · 따옴표 · 꺾쇠 · 역슬래시 · 200자 초과는 버린다(세션 id 의 여러 모양은 받는다)
//  S10 저장된 행을 읽을 때도 같은 자를 댄다 — 규격 밖 행(옛 판 · 손으로 고친 행)은 화면에 안 싣는다
//  S11 입력 자체가 객체가 아니면(배열 · null · 글자) 아무것도 안 넣는다
//  C1 ★화면 저장소 표(web/lib/pane-sync-merge.ts PANE_SYNC_STORES · PaneStoreName)와 서버 표(PANE_STATE_STORES)가 같은 이름 집합이다
//  C2 화면의 키 자 · 지식 문서 키 자가 서버 것과 글자까지 같다(한쪽만 고치면 화면은 보냈다고 믿고 서버는 버린다)
//  C3 ★배치에서 맞추지 않는 값(act · sideOn · bottomOn · 뷰어 탭)은 화면이 서버에 싣지 않는다(sharedLayout 이 넷만 만든다)
//  C4 ★새 id 로 이어지는 세 자리(복원 박스 · 노드 · 이어 붙이기)가 전부 곁칸 기억을 옮긴다 — 이정표를 적는 곳마다 승계 함수를 부르고, 그 함수가
//      carryPaneStateToSession 을 불러 «바뀌었다» 를 민다(#6256 후속). 화면의 rekeySession 도 같은 저장소 묶음(웹 · 뷰어 파일 · 뷰어 탭 + 켠 탭)을 옮긴다
import { strict as assert } from "node:assert";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KDOC_KEY_RE, KEY_RE, PANE_STATE_STORES, SESSION_PANE_STORES, entriesFromRows, isPaneWebUrl, normalizePanePatch } from "./pane-state-store.js";

function repoRoot(): string {
  let d = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(d, "package.json"))) return d;
    d = path.dirname(d);
  }
  throw new Error("레포 뿌리를 찾지 못했다");
}
const ROOT = repoRoot();
const WEB = readFileSync(path.join(ROOT, "web/lib/pane-sync-merge.ts"), "utf8");

const norm = (input: unknown) => normalizePanePatch(input);

test("S1 허용목록 밖 저장소는 버리고 개수를 센다", () => {
  const { patch, dropped } = norm({ set: { nope: { a: 1 }, web: { s1: "https://a.com/" } }, del: { nope2: ["x"] } });
  assert.deepEqual(patch.set, { web: { s1: "https://a.com/" } });
  assert.deepEqual(patch.del, {});
  assert.equal(dropped.nope, 1);
  assert.equal(dropped.nope2, 1);
});

test("S2 ★웹 주소는 http(s) 만 받는다 — iframe src 로 실리는 값이다", () => {
  const ok = ["https://a.com/x?y=1", "http://localhost:8080/ui/#/s/box-1", "HTTPS://A.COM/"];
  const bad = ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<script>1</script>", " https://a.com", "about:blank",
    "file:///etc/passwd", "https:\n//a.com", "https://" + "a".repeat(4096), "", 5, null];
  for (const u of ok) assert.ok(isPaneWebUrl(u), `받아야 한다: ${u}`);
  for (const u of bad) assert.ok(!isPaneWebUrl(u), `버려야 한다: ${String(u).slice(0, 40)}`);
  const { patch, dropped } = norm({ set: { web: { s1: "javascript:alert(document.cookie)", s2: "https://ok.example/" } } });
  assert.deepEqual(patch.set.web, { s2: "https://ok.example/" }, "javascript: 주소가 저장소에 들어간다");
  assert.equal(dropped.web, 1);
});

test("S3 배치 — 키는 p:<숫자> · last · seeded, 값은 객체이고 16000자 안", () => {
  const lay = { main: ["sessions"], side: ["console", "web"], bottom: [], pin: [] };
  const { patch, dropped } = norm({ set: { layout: { "p:12": lay, last: lay, seeded: { tasks: 1 }, "p:abc": lay, x: lay, "p:13": [1], "p:14": { big: "x".repeat(16_001) } } } });
  assert.deepEqual(Object.keys(patch.set.layout).sort(), ["last", "p:12", "seeded"]);
  assert.equal(dropped.layout, 4);
});

test("S4 켜 둔 탭 — main · side · bottom 의 문자열만, 남는 게 없으면 버린다", () => {
  const { patch, dropped } = norm({ set: { act: { "box-a": { side: "web#2", foo: 1, main: 5 }, "box-b": { foo: "x" }, "box-c": "web" } } });
  assert.deepEqual(patch.set.act, { "box-a": { side: "web#2" } });
  assert.equal(dropped.act, 2);
});

test("S5 지식 문서 — 키 <숫자>:<탭 열쇠>, 값은 n 필수(t 는 있으면)", () => {
  const { patch, dropped } = norm({ set: { kdoc: { "12:kdoc#2": { n: "some-doc", t: "제목", z: 1 }, "12:kdoc": { n: "only" }, "x:kdoc": { n: "a" }, "13:kdoc": { t: "제목만" } } } });
  assert.deepEqual(patch.set.kdoc, { "12:kdoc#2": { n: "some-doc", t: "제목" }, "12:kdoc": { n: "only" } });
  assert.equal(dropped.kdoc, 2);
});

test("S6 뷰어 목록 — 문자열 배열, 겹침은 접고 100개까지 · 뷰어 파일은 2048자 안의 한 줄", () => {
  const many = Array.from({ length: 150 }, (_, i) => (i ? `editor#${i + 1}` : "editor"));
  const { patch, dropped } = norm({ set: { viewers: { s1: ["editor", "editor", 3, "editor#2"], s2: many, s3: "editor" }, viewer: { s1: "docs/a.md", s2: "x".repeat(2049), s3: "a\nb" } } });
  assert.deepEqual(patch.set.viewers.s1, ["editor", "editor#2"]);
  assert.equal((patch.set.viewers.s2 as string[]).length, 100);
  assert.deepEqual(patch.set.viewer, { s1: "docs/a.md" });
  assert.equal(dropped.viewers, 1);
  assert.equal(dropped.viewer, 2);
});

test("S7 기본 앱 — 키는 list 하나", () => {
  const { patch, dropped } = norm({ set: { apps: { list: ["web", "timeline"], other: ["web"] } } });
  assert.deepEqual(patch.set.apps, { list: ["web", "timeline"] });
  assert.equal(dropped.apps, 1);
});

test("S8 지우기 — 키 모양이 틀리면 센다 · 같은 항목이 set 에도 있으면 set 이 이긴다", () => {
  const { patch, dropped } = norm({ set: { web: { s1: "https://a.com/" } }, del: { web: ["s1", "s2", "s2", "bad key"], layout: ["p:1", "p:x"], act: "s1" } });
  assert.deepEqual(patch.set, { web: { s1: "https://a.com/" } });
  assert.deepEqual(patch.del, { web: ["s2"], layout: ["p:1"] });
  assert.equal(dropped.web, 1);
  assert.equal(dropped.layout, 1);
  assert.equal(dropped.act, 1);
});

test("S9 키 — 공백 · 제어문자 · 따옴표 · 꺾쇠 · 역슬래시 · 200자 초과는 버리고, 세션 id 의 여러 모양은 받는다", () => {
  const good = ["box-sangmin-yoon-0bfd8541", "box-a#2", "p12", "9f1c2a3b-0000-4a5b-8c9d-1234567890ab", "node:mini/box-1", "a@b", "x".repeat(200)];
  const bad = ["a b", "a\tb", "a\u0001b", "a'b", 'a"b', "a<b", "a`b", "a\\b", "x".repeat(201)];
  for (const k of good) assert.ok(KEY_RE.test(k), `받아야 한다: ${k.slice(0, 30)}`);
  for (const k of bad) assert.ok(!KEY_RE.test(k), `버려야 한다: ${JSON.stringify(k).slice(0, 30)}`);
  const set = Object.fromEntries([...good, ...bad].map((k) => [k, "https://a.com/"]));
  const { patch, dropped } = norm({ set: { web: set } });
  assert.deepEqual(Object.keys(patch.set.web).sort(), [...good].sort());
  assert.equal(dropped.web, bad.length);
});

test("S10 읽을 때도 같은 자를 댄다 — 규격 밖 행은 화면에 싣지 않는다", () => {
  const out = entriesFromRows([
    { store: "web", k: "s1", v: "javascript:alert(1)" },
    { store: "web", k: "s2", v: "https://ok.example/" },
    { store: "gone", k: "x", v: 1 },
    { store: "layout", k: "p:1", v: "not-an-object" },
    { store: "act", k: "s1", v: { side: "files", junk: true } },
  ]);
  assert.deepEqual(out, { web: { s2: "https://ok.example/" }, act: { s1: { side: "files" } } });
});

test("S11 입력이 객체가 아니면 아무것도 안 넣는다", () => {
  for (const x of [null, undefined, "x", 5, [], [{ set: {} }]]) {
    const { patch } = norm(x);
    assert.deepEqual(patch, { set: {}, del: {} }, JSON.stringify(x));
  }
  const { patch } = norm({ set: [], del: "x" });
  assert.deepEqual(patch, { set: {}, del: {} });
});

test("C1 ★화면 저장소 표와 서버 표가 같은 이름 집합이다(한쪽에만 있으면 화면은 보냈다고 믿고 서버는 조용히 버린다)", () => {
  const m = /export const PANE_SYNC_STORES: readonly PaneStoreName\[\] = \[([^\]]*)\]/.exec(WEB);
  assert.ok(m, "web/lib/pane-sync-merge.ts 에서 PANE_SYNC_STORES 를 찾지 못했다");
  const web = [...m![1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]).sort();
  assert.ok(web.length > 0, "화면 표가 비어 있다(스캐너 배선 확인)");
  assert.deepEqual(web, Object.keys(PANE_STATE_STORES).sort());
  const t = /export type PaneStoreName = ([^;]+);/.exec(WEB);
  assert.ok(t, "PaneStoreName 형을 찾지 못했다");
  assert.deepEqual([...t![1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]).sort(), web);
});

test("C2 화면의 키 자 · 지식 문서 키 자가 서버 것과 글자까지 같다", () => {
  const k = /export const KEY_OK = \/(.+)\/([a-z]*);/.exec(WEB);
  assert.ok(k, "KEY_OK 를 찾지 못했다");
  assert.equal(k![1], KEY_RE.source);
  assert.equal(k![2], KEY_RE.flags);
  const kd = /export const KDOC_KEY_OK = \/(.+)\/([a-z]*);/.exec(WEB);
  assert.ok(kd, "KDOC_KEY_OK 를 찾지 못했다");
  assert.equal(kd![1], KDOC_KEY_RE.source);
  assert.equal(kd![2], KDOC_KEY_RE.flags);
});

test("C3 ★배치에서 맞추지 않는 값은 화면이 싣지 않는다 — sharedLayout 은 main · side · bottom · pin 넷만, 뷰어 탭은 걸러서", () => {
  const m = /export function sharedLayout\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(WEB);
  assert.ok(m, "sharedLayout 을 찾지 못했다");
  const ret = /return \{([^}]*)\};/.exec(m![1]);
  assert.ok(ret, "sharedLayout 의 반환을 찾지 못했다");
  const keys = [...ret![1].matchAll(/(\w+):/g)].map((x) => x[1]).sort();
  assert.deepEqual(keys, ["bottom", "main", "pin", "side"], "배치에 이 기기 값(act · sideOn · bottomOn)이 실린다 — 두 기기가 서로 고쳐 적는 고리가 열린다");
  assert.match(m![1], /isViewerTab/, "뷰어 탭을 거르지 않는다");
});

test("C4 ★새 id 로 이어지는 세 자리가 전부 곁칸 기억을 옮긴다 — 서버(이정표 자리마다 승계) · 화면(rekeySession)이 같은 저장소 묶음", () => {
  const routes = readFileSync(path.join(ROOT, "src/terminal/routes.ts"), "utf8");
  const marks = [...routes.matchAll(/await markSessionSuperseded\(/g)].length;
  const carries = [...routes.matchAll(/await carryAsksToRestored\(/g)].length;
  assert.ok(marks >= 3, `이정표를 적는 자리가 셋 이상이어야 한다(실제 ${marks})`);
  assert.equal(carries, marks, "이정표를 적는 자리마다 승계(carryAsksToRestored)를 불러야 한다 — 빠진 갈래는 이어진 세션의 웹 탭이 빈 페이지로 선다");
  const body = /async function carryAsksToRestored\(oldId: string, newId: string\): Promise<void> \{([\s\S]*?)\n\}/.exec(routes);
  assert.ok(body, "carryAsksToRestored 를 찾지 못했다");
  assert.match(body![1], /carryPaneStateToSession\(oldId, newId\)/, "승계가 곁칸 기억을 옮기지 않는다");
  assert.match(body![1], /type: "pane"/, "옮긴 뒤 «바뀌었다» 를 밀지 않는다 — 열린 화면이 받아 가지 않는다");
  //  서버가 옮기는 저장소 = 세션마다 적는 저장소(허용목록 안) — 화면이 rekeySession 에서 옮기는 저장소와 같은 묶음
  assert.deepEqual([...SESSION_PANE_STORES].sort(), ["act", "viewer", "viewers", "web"]);
  for (const st of SESSION_PANE_STORES) assert.ok(PANE_STATE_STORES[st], `허용목록에 없는 저장소: ${st}`);
  const panes = readFileSync(path.join(ROOT, "web/v2/panes.ts"), "utf8");
  const rk = /function rekeySession\(oldId: string, newId: string\): boolean \{([\s\S]*?)\n  \}/.exec(panes);
  assert.ok(rk, "rekeySession 을 찾지 못했다");
  assert.match(rk![1], /\[PANE_WEB_URL_KEY, PANE_ED_PATH_KEY, PANE_ED_TABS_KEY\]\) carrySessionSlots\(key, oldId, newId\)/, "화면이 웹 주소 · 뷰어 파일 · 뷰어 탭을 새 id 로 옮기지 않는다");
  assert.match(rk![1], /readActs\(\)/, "화면이 켠 탭(act)을 새 id 로 옮기지 않는다");
});
