#!/usr/bin/env node
// #5965 연결 화면 — 판정(web/lib/connect-hub-view.ts). 순수 함수라 표로 돈다.
//
//  AI 계정 · 쓰던 앱 · 데이터베이스 · 코드 저장소가 같은 모양의 칸으로 한 화면에 서고, 고른 칸의 연결이 오른쪽에 열린다(2026-12-08 원준
//  «외부 앱 연결 화면을 완전히 새로 · DB 와 코드 저장소도 그냥 앱을 연결하는 것처럼»). 같은 화면이 처음 설정 모드와 평상시 모드로 쓰인다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  H. 무엇을 어떤 칸으로 보일까
//   H1  AI — 로그인됨 · 안 됨 · 모름(재 보지 않음)        → 연결됨(on) · 연결 전(off) · 눌러서 확인(unknown). 어느 것이든 같은 자리(_ai)를 연다
//   H2  AI 를 못 읽음(null)                               → 못 읽음 칸 하나(그래도 _ai 는 열린다 — 그 화면이 스스로 다시 읽는다)
//   H2b AI 가 하나도 없다(빈 목록)                        → 칸 0개(못 읽은 것과 다르다)
//   H3  앱 — 차례: 하나만 더 → 연결 전 → 연결됨 → 준비 필요 → 못 읽음. 같은 묶음 안에서는 받은 차례 그대로
//   H4  앱을 못 읽음(null)                                → 못 읽음 칸 하나 · 누를 곳 없음(pane '')
//   H5  데이터 · 코드 — 코드 저장소는 늘, 데이터베이스는 등록할 수 있는 사람에게만(앞에). 수: N → «N개/곳 연결됨»(on) · 0 → 연결 전(off) · null → 못 읽음
//   H6  경계 — 정확히 1 은 연결됨, 0 은 연결 전
//   H7  ★ 같은 모양 — 묶음이 달라도 칸은 같은 칸(열쇠 일곱 개)이다
//  C. 연결된 수 — on 만 센다(하나만 더 · 모름은 세지 않는다)
//  P. 주소의 칸 이름 → 오른쪽에 열 것
//   P1  _ai · _git 는 늘 / _db 는 그 칸이 있을 때만(권한 없는 사람이 주소로 들어와도 열지 않는다)
//   P2  앱 — 목록에 있을 때만 / 없는 앱 · 모르는 밑줄 이름 → null
//   P3  앱 목록을 못 읽었으면 이름을 믿고 연다(그 앱 상세가 스스로 다시 읽는다) — 밑줄 이름은 여전히 아니다
//   P4  빈 글 · null · undefined · 공백 → null / 앞뒤 공백은 뗀다
//  S. 칸이 골라져 있나 — AI 칸은 _ai 일 때 전부 / 누를 곳 없는 칸은 절대 아니다 / 아무것도 안 고름 → 전부 아니다
//  L. 처음 설정 모드의 링크
//   L1  #/connect · #/connect/ → 고른 것을 푼다
//   L2  #/connect/<칸> → 그 칸(퍼센트 풀기 · 물음표 뒤는 버린다 · 밑줄 칸 포함)
//   L3  그 밖의 앱 안 주소(#/s/… · #/ · #/connectx · #/connect/a/b) → 막는다
//   L4  바깥 주소 · 빈 값 · null → 건드리지 않는다
//   L5  깨진 퍼센트 글자 → 막는다(던지지 않는다)
//  A. 앱 칸의 재료
//   A1  연결 상태를 읽음 + 내 연결 표 → 상태가 정본, 거기 없는 «관리자가 등록한 앱» 만 뒤에 보탠다(표의 기본 앱 · 겹치는 앱은 보태지 않는다)
//   A2  연결 상태를 읽음 + 내 연결 표 못 읽음 → 상태 그대로
//   A3  연결 상태를 못 읽음 + 내 연결 표 → 표의 앱 전부(연결됨/눌러서 보기 — «연결 전» 이라고 말하지 않는다)
//   A4  둘 다 못 읽음 → null
//  F. 처음 설정을 끝낼 때 보낼 것 — 이름 null · 다음 걸음 later / 올린 파일: 없음 → 칸 없음 · 올리는 중 → running · 다 올림 → done
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const out = mkdtempSync(path.join(tmpdir(), "connect-hub-view-"));
let M = null;
try {
  execFileSync(path.join(path.resolve(import.meta.dirname, ".."), "node_modules/.bin/tsc"),
    [path.join(root, "web/lib/connect-hub-view.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
    { stdio: "pipe" });
  M = await import(path.join(out, "connect-hub-view.js"));
} catch (_) { /* 고치기 전 코드에는 이 모듈이 없다 — 아래 행마다 빨갛게 떨어진다 */ }
const need = () => { assert.ok(M, "web/lib/connect-hub-view.ts 가 없다 — 연결 화면의 판정이 없다"); return M; };

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

const IN = (o = {}) => ({ ai: [], apps: [], repos: 0, dbs: 0, canDb: false, ...o });
const AI = [{ key: "claude", label: "Claude", loggedIn: true }, { key: "codex", label: "ChatGPT", loggedIn: false }, { key: "cursor", label: "Cursor", loggedIn: null }];
const APPS = [
  { app: "slack", label: "Slack", bucket: "on", word: "모으는 중" },
  { app: "notion", label: "Notion", bucket: "off", word: "바로 연결할 수 있어요" },
  { app: "github", label: "GitHub", bucket: "soon", word: "먼저 준비가 필요해요" },
  { app: "google", label: "Google", bucket: "half", word: "하나만 더 하면 돼요" },
  { app: "linear", label: "Linear", bucket: "off", word: "바로 연결할 수 있어요" },
  { app: "figma", label: "Figma", bucket: "err", word: "상태를 불러오지 못했어요" },
  { app: "clickup", label: "ClickUp", bucket: "on", word: "모으는 중" },
];

t("H1 ★ AI 칸 — 로그인됨 · 안 됨 · 모름이 서로 다른 말과 빛깔로, 어느 것이든 같은 자리(_ai)를 연다", () => {
  const g = need().hubTiles(IN({ ai: AI }));
  assert.deepEqual(g.ai.map((x) => [x.key, x.label, x.word, x.tone, x.pane, x.icon]), [
    ["ai:claude", "Claude", "연결됨", "on", "_ai", "claude"],
    ["ai:codex", "ChatGPT", "연결 전", "off", "_ai", "codex"],
    ["ai:cursor", "Cursor", "눌러서 확인", "unknown", "_ai", "cursor"],
  ]);
});
t("H2 AI 를 못 읽었으면 못 읽음 칸 하나 — 그래도 그 자리는 열린다. 하나도 없는 것(빈 목록)과는 다르다", () => {
  const unread = need().hubTiles(IN({ ai: null })).ai;
  assert.equal(unread.length, 1); assert.equal(unread[0].tone, "err"); assert.equal(unread[0].pane, "_ai");
  assert.deepEqual(need().hubTiles(IN({ ai: [] })).ai, [], "AI 가 없는데 «못 읽음» 이라고 말한다");
});
t("H3 ★ 앱 칸의 차례 — 손볼 것부터(하나만 더 → 연결 전 → 연결됨 → 준비 필요 → 못 읽음), 같은 묶음 안에서는 받은 차례 그대로", () => {
  const g = need().hubTiles(IN({ apps: APPS }));
  assert.deepEqual(g.apps.map((x) => x.pane), ["google", "notion", "linear", "slack", "clickup", "github", "figma"]);
  assert.deepEqual(g.apps.map((x) => x.tone), ["half", "off", "off", "on", "on", "soon", "err"]);
  assert.deepEqual(g.apps[0], { key: "app:google", kind: "app", icon: "google", label: "Google", word: "하나만 더 하면 돼요", tone: "half", pane: "google" });
  assert.equal(APPS[0].app, "slack", "받은 목록을 고쳐 쓴다");
});
t("H4 앱을 못 읽었으면 못 읽음 칸 하나 — 누를 곳이 없다(거짓 «연결 전» 을 만들지 않는다)", () => {
  const a = need().hubTiles(IN({ apps: null })).apps;
  assert.equal(a.length, 1); assert.equal(a[0].tone, "err"); assert.equal(a[0].pane, "");
});
t("H5 ★ 데이터베이스 · 코드 저장소도 앱과 같은 칸이다 — 코드 저장소는 늘, 데이터베이스는 등록할 수 있는 사람에게만", () => {
  const member = need().hubTiles(IN({ repos: 3, dbs: 2, canDb: false })).data;
  assert.deepEqual(member, [{ key: "data:git", kind: "data", icon: "repo", label: "코드 저장소", word: "3개 연결됨", tone: "on", pane: "_git" }]);
  const admin = need().hubTiles(IN({ repos: 0, dbs: 2, canDb: true })).data;
  assert.deepEqual(admin, [
    { key: "data:db", kind: "data", icon: "db", label: "데이터베이스", word: "2곳 연결됨", tone: "on", pane: "_db" },
    { key: "data:git", kind: "data", icon: "repo", label: "코드 저장소", word: "연결 전", tone: "off", pane: "_git" },
  ]);
  const unread = need().hubTiles(IN({ repos: null, dbs: null, canDb: true })).data;
  assert.deepEqual(unread.map((x) => x.tone), ["err", "err"]);
});
t("H6 경계 — 정확히 1 은 연결됨, 0 은 연결 전", () => {
  assert.equal(need().hubTiles(IN({ repos: 1 })).data[0].tone, "on"); assert.equal(need().hubTiles(IN({ repos: 1 })).data[0].word, "1개 연결됨");
  assert.equal(need().hubTiles(IN({ repos: 0 })).data[0].tone, "off");
});
t("H7 ★ 같은 모양 — AI 계정 · 앱 · 데이터 · 코드의 칸이 전부 같은 일곱 칸으로 이뤄진다", () => {
  const g = need().hubTiles(IN({ ai: AI, apps: APPS, repos: 1, dbs: 1, canDb: true }));
  const all = [...g.ai, ...g.apps, ...g.data];
  assert.equal(all.length, 3 + 7 + 2);
  for (const x of all) assert.deepEqual(Object.keys(x).sort(), ["icon", "key", "kind", "label", "pane", "tone", "word"], x.key);
  assert.equal(new Set(all.map((x) => x.key)).size, all.length, "칸의 열쇠가 겹친다");
});
t("C 연결된 수 — 연결됨(on)만 센다. 하나만 더 · 모름 · 못 읽음은 세지 않는다", () => {
  const g = need().hubTiles(IN({ ai: AI, apps: APPS, repos: 1, dbs: 0, canDb: true }));
  assert.deepEqual(need().hubCounts(g), { ai: 1, apps: 2, data: 1 });
  assert.deepEqual(need().hubCounts(need().hubTiles(IN({ ai: null, apps: null, repos: null }))), { ai: 0, apps: 0, data: 0 });
});

t("P1 ★ _ai · _git 는 늘 열린다. _db 는 그 칸이 있을 때만 — 권한 없는 사람이 주소로 들어와도 열지 않는다", () => {
  const member = need().hubTiles(IN({ ai: AI, apps: APPS })), admin = need().hubTiles(IN({ ai: AI, apps: APPS, canDb: true }));
  assert.equal(need().hubPane("_ai", member), "_ai"); assert.equal(need().hubPane("_git", member), "_git");
  assert.equal(need().hubPane("_db", member), null); assert.equal(need().hubPane("_db", admin), "_db");
});
t("P2 앱 — 목록에 있을 때만 연다. 없는 앱 · 모르는 밑줄 이름은 열지 않는다", () => {
  const g = need().hubTiles(IN({ apps: APPS }));
  assert.equal(need().hubPane("slack", g), "slack");
  for (const bad of ["asana", "_x", "_", "Slack", "app:slack"]) assert.equal(need().hubPane(bad, g), null, bad);
});
t("P3 앱 목록을 못 읽었으면 이름을 믿고 연다 — 밑줄 이름은 여전히 아니다", () => {
  const g = need().hubTiles(IN({ apps: null }));
  assert.equal(need().hubPane("slack", g), "slack"); assert.equal(need().hubPane("_x", g), null);
});
t("P4 빈 글 · null · undefined · 공백은 «고른 것 없음», 앞뒤 공백은 뗀다", () => {
  const g = need().hubTiles(IN({ apps: APPS }));
  for (const none of ["", null, undefined, "   "]) assert.equal(need().hubPane(none, g), null, JSON.stringify(none));
  assert.equal(need().hubPane("  slack ", g), "slack");
});
t("S 칸이 골라져 있나 — AI 칸은 _ai 일 때 전부, 누를 곳 없는 칸은 절대 아니다", () => {
  const g = need().hubTiles(IN({ ai: AI, apps: null, repos: 1 }));
  assert.deepEqual(g.ai.map((x) => need().tileSelected(x, "_ai")), [true, true, true]);
  assert.deepEqual(g.ai.map((x) => need().tileSelected(x, "_git")), [false, false, false]);
  assert.equal(need().tileSelected(g.apps[0], ""), false); assert.equal(need().tileSelected(g.apps[0], null), false);
  assert.equal(need().tileSelected(g.data[0], "_git"), true); assert.equal(need().tileSelected(g.data[0], null), false);
});

t("L1·L2 ★ 연결 주소는 이 화면 안에서 연다 — #/connect 는 고른 것을 풀고, #/connect/<칸> 은 그 칸을 연다", () => {
  for (const h of ["#/connect", "#/connect/", "#/connect?x=1"]) assert.deepEqual(need().hubLink(h), { do: "clear" }, h);
  assert.deepEqual(need().hubLink("#/connect/slack"), { do: "open", pane: "slack" });
  assert.deepEqual(need().hubLink("#/connect/_git"), { do: "open", pane: "_git" });
  assert.deepEqual(need().hubLink("#/connect/slack?from=x"), { do: "open", pane: "slack" });
  assert.deepEqual(need().hubLink("#/connect/my%20app"), { do: "open", pane: "my app" });
});
t("L3 ★ 그 밖의 앱 안 주소는 막는다 — 처음 설정을 끊지 않는다", () => {
  for (const h of ["#/", "#/s/abc", "#/system/people", "#/connectx", "#/connect/a/b", "#", "#/welcome"]) assert.deepEqual(need().hubLink(h), { do: "block" }, h);
});
t("L4 바깥 주소 · 빈 값은 건드리지 않는다(브라우저가 연다)", () => {
  for (const h of ["https://slack.com/oauth", "http://x.test/#/connect", "mailto:a@b.c", "", null, undefined]) assert.deepEqual(need().hubLink(h), { do: "pass" }, String(h));
});
t("L5 깨진 퍼센트 글자 — 던지지 않고 막는다", () => {
  assert.deepEqual(need().hubLink("#/connect/%E0%A4%A"), { do: "block" });
});

const MINE = [
  { key: "slack", label: "Slack", dynamic: false, connected: true },
  { key: "asana", label: "Asana", dynamic: true, connected: true },
  { key: "hubspot", label: "Hubspot", dynamic: true, connected: false },
  { key: "jira", label: "Jira", dynamic: false, connected: false },
];
t("A1 ★ 연결 상태가 정본이다 — 거기 없는 «관리자가 등록한 앱» 만 뒤에 보탠다(겹치는 앱 · 표의 기본 앱은 보태지 않는다)", () => {
  const r = need().hubApps(APPS, [...MINE, { key: "notion", label: "Notion(등록)", dynamic: true, connected: true }]);
  assert.deepEqual(r.slice(0, APPS.length), APPS);
  assert.deepEqual(r.slice(APPS.length), [
    { app: "asana", label: "Asana", bucket: "on", word: "내 계정으로 연결됨" },
    { app: "hubspot", label: "Hubspot", bucket: "off", word: "연결 전" },
  ]);
});
t("A2 내 연결 표를 못 읽었으면 연결 상태 그대로", () => assert.deepEqual(need().hubApps(APPS, null), APPS));
t("A3 ★ 연결 상태를 못 읽었으면 내 연결 표의 앱으로 칸을 세운다 — 연결 안 된 앱을 «연결 전» 이라고 단정하지 않는다", () => {
  const r = need().hubApps(null, MINE);
  assert.deepEqual(r.map((x) => [x.app, x.bucket]), [["slack", "on"], ["asana", "on"], ["hubspot", "off"], ["jira", "off"]]);
  assert.equal(r[0].word, "내 계정으로 연결됨");
  for (const x of r.filter((y) => y.bucket === "off")) assert.notEqual(x.word, "연결 전", x.app);
});
t("A4 둘 다 못 읽었으면 null — 못 읽음 칸이 선다", () => {
  assert.equal(need().hubApps(null, null), null);
  assert.equal(need().hubTiles(IN({ apps: need().hubApps(null, null) })).apps[0].tone, "err");
});

t("F ★ 처음 설정을 끝낼 때 — 이름은 보내지 않고(null) 다음 걸음은 later. 올린 파일은 있을 때만, 다 올렸는지를 싣는다", () => {
  assert.deepEqual(need().hubFinishBody({ uploaded: 0, uploadDone: false }), { name: null, next: "later" });
  assert.deepEqual(need().hubFinishBody({ uploaded: 0, uploadDone: true }), { name: null, next: "later" }, "올린 것이 없는데 올렸다고 보낸다");
  assert.deepEqual(need().hubFinishBody({ uploaded: 1, uploadDone: false }), { name: null, next: "later", upload: "running" });
  assert.deepEqual(need().hubFinishBody({ uploaded: 7, uploadDone: true }), { name: null, next: "later", upload: "done" });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
