#!/usr/bin/env node
// #5965 연결 화면 — 판정(web/lib/connect-hub-view.ts). 순수 함수라 표로 돈다.
//
//  AI 계정 · 외부 앱 · 코드 저장소 · 데이터베이스가 같은 모양의 줄로 서고(묶음 넷), 연결은 세션이 한다(2026-12-08 원준
//  «외부 앱 연결 화면을 완전히 새로» · «AI 계정부터» · «터미널 세션을 띄워서 걔가 브라우저를 조작하면서» · «카테고리가 외부 앱 / 코드 저장소 /
//  데이터베이스 3개가 되도록»). 같은 화면이 처음 설정 모드와 평상시 모드로 쓰인다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  H. 무엇을 어떤 줄로 보일까
//   H1  AI — 로그인됨 · 안 됨 · 모름        → 연결됨(on) · 연결 전(off) · 눌러서 확인(unknown). 어느 것이든 같은 자리(_ai)
//   H2  AI 를 못 읽음(null) → 못 읽음 줄 하나 / 하나도 없다(빈 목록) → 0줄
//   O1  앱 차례 — 하나만 더 → 연결됨 → 연결 전 → 준비 필요 → 못 읽음. 같은 묶음 안에서는 받은 차례 그대로
//   O2  ★ 빈 목록 · 한 개 → 그대로
//   H4  앱을 못 읽음(null) → 못 읽음 줄 하나 · 누를 곳 없음
//   G1  코드 저장소 — 지원하는 곳마다 줄 하나(깃허브 → 깃랩 → 다른 Git 서버), 등록된 저장소는 주소의 호스트로 센다
//   G2  ★ 저장소 0개 → 세 줄 전부 연결 전 / 못 읽음 → 못 읽음 줄 하나(_git 는 열린다)
//   G3  ★ 경계 — 호스트 판정(ssh 주소 · 회사 깃허브 · 비슷한 이름 · 경로에만 있는 이름 · 대문자 · 계정 정보 · 포트 · 빈 값)
//   DK  등록된 한 곳이 어느 줄인가(6판) — DK1 회사 pg  DK2 mysql · IP  DK3 rds(두 드라이버 · 중국 리전)  DK4 supabase  DK5 neon  DK6 cloud sql
//       DK7 ★ 호스트 없음 → 드라이버 줄  DK8 ★ 꼬리만 닮은 남의 도메인 → 드라이버 줄  DK9 ★ 대문자 · 끝 점 · 포트  DK10 ★ 모르는 드라이버 → 어느 줄도 아님
//       DK11 드라이버 대문자 · 빈칸  DK12 ★ 경계 — 꼬리와 정확히 같은 호스트
//   DT  데이터베이스 묶음(6판) — DT1 ★ 0곳 → 줄 6개 정해진 차례 · 모두 연결 전  DT2 섞어 4곳 → 한 곳은 한 줄에만(합 4)  DT3 ★ 모르는 드라이버만
//       DT4 ★ 못 읽음 → 못 읽음 줄 하나  DT5 관리자 아님 → 묶음 없음
//   H7  ★ 같은 모양 — 묶음이 달라도 줄은 같은 일곱 칸 · 열쇠가 겹치지 않는다
//   C   연결된 수 — on 만 센다. 코드 저장소 + 데이터베이스가 data 한 수다
//  P. 주소의 칸 이름 → 열 것 (P1 _ai · _git 늘 / _db 는 묶음이 있을 때만  P2 앱은 목록에 있을 때만  P3 못 읽었으면 이름을 믿는다  P4 빈 값)
//  V. 지금 보일 것 (V1 고른 것 없음 → 그 단계 목록  V2 _ai → AI 단계  V3 앱 키 → 앱 단계의 상세  V4 _git · _db  V5 ★ '' · undefined)
//  T. 단계 단추 (T1 AI 0 → 건너뛰기  T2 ★ 정확히 1 → 다음  T3 2 → 다음  T4 앱 단계 → 끝내기  T5 ★ NaN · 음수 · undefined → 0)
//  Q. 단계 표시 (Q1 · Q2 · Q3 지나쳤다고 됨으로 치지 않는다 · Q4 코드 · 데이터도 센다)
//  R. 줄의 오른쪽 끝 (R1 앱 on  R2 half  R3 off  R4 soon  R5 못 읽음  R6 코드 · 데이터 on  R7 코드 · 데이터 off / 못 읽음)
//  W. [연결] 이 무엇을 하나 (W1 앱 · AI 1 · 브라우저 있음 → 세션  W2 ★ AI 0 → AI 부터  W3 ★ 브라우저 없음 → 상세  W4 앱이 아닌 줄 → 상세  W5 ★ AI 수가 NaN · 음수)
//  Y. 세션에 넣을 말 — 앱 이름을 싣는다 / ★ 빈 이름
//  K. 맡긴 차례의 얼굴 (K1 앞 = 연결 중 · 뒤 = 다음 차례  K2 연결된 줄은 빠진다  K3 ★ 빈 차례 · 목록에 없는 열쇠 · 겹친 열쇠  K4 넘김 중 = 내 차례)
//  N. 평상시 AI 접기 (N1 일부 연결 → 접는다  N2 ★ 0개 연결 → 접지 않는다  N3 전부 연결 · 빈 목록 → 접을 것 없음)
//  L. 처음 설정 모드의 링크 (L1 · L2 · L3 · L4 · L5)   A. 앱 줄의 재료 (A1–A4)   F. 처음 설정을 끝낼 때 보낼 것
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

const IN = (o = {}) => ({ ai: [], apps: [], repos: [], dbs: [], canDb: false, ...o });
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
const REPOS = ["https://github.com/acme/web.git", "git@gitlab.com:acme/api.git", "https://git.acme.test/ops/infra.git", ""];
const tile = (o) => ({ key: "app:x", kind: "app", icon: "x", label: "X", word: "", tone: "off", pane: "x", ...o });

t("H1 ★ AI 줄 — 로그인됨 · 안 됨 · 모름이 서로 다른 말과 빛깔로, 어느 것이든 같은 자리(_ai)를 연다", () => {
  const g = need().hubTiles(IN({ ai: AI }));
  assert.deepEqual(g.ai.map((x) => [x.key, x.label, x.word, x.tone, x.pane, x.icon]), [
    ["ai:claude", "Claude", "연결됨", "on", "_ai", "claude"],
    ["ai:codex", "ChatGPT", "연결 전", "off", "_ai", "codex"],
    ["ai:cursor", "Cursor", "눌러서 확인", "unknown", "_ai", "cursor"],
  ]);
});
t("H2 AI 를 못 읽었으면 못 읽음 줄 하나 — 하나도 없는 것(빈 목록)과는 다르다", () => {
  const unread = need().hubTiles(IN({ ai: null })).ai;
  assert.equal(unread.length, 1); assert.equal(unread[0].tone, "err"); assert.equal(unread[0].pane, "_ai");
  assert.deepEqual(need().hubTiles(IN({ ai: [] })).ai, [], "AI 가 없는데 «못 읽음» 이라고 말한다");
});
t("O1 ★ 앱 줄의 차례 — 손볼 것 → 연결됨 → 연결 전 → 준비 필요 → 못 읽음, 같은 묶음 안에서는 받은 차례 그대로", () => {
  const g = need().hubTiles(IN({ apps: APPS }));
  assert.deepEqual(g.apps.map((x) => x.pane), ["google", "slack", "clickup", "notion", "linear", "github", "figma"]);
  assert.deepEqual(g.apps.map((x) => x.tone), ["half", "on", "on", "off", "off", "soon", "err"]);
  assert.deepEqual(g.apps[0], { key: "app:google", kind: "app", icon: "google", label: "Google", word: "하나만 더 하면 돼요", tone: "half", pane: "google" });
  assert.equal(APPS[0].app, "slack", "받은 목록을 고쳐 쓴다");
});
t("O2 ★ 앱이 없거나 하나뿐이면 그대로다", () => {
  assert.deepEqual(need().hubTiles(IN({ apps: [] })).apps, []);
  assert.deepEqual(need().hubTiles(IN({ apps: [APPS[1]] })).apps.map((x) => x.key), ["app:notion"]);
});
t("H4 앱을 못 읽었으면 못 읽음 줄 하나 — 누를 곳이 없다(거짓 «연결 전» 을 만들지 않는다)", () => {
  const a = need().hubTiles(IN({ apps: null })).apps;
  assert.equal(a.length, 1); assert.equal(a[0].tone, "err"); assert.equal(a[0].pane, ""); assert.equal(a[0].label, "외부 앱");
});

t("G1 ★ 코드 저장소 — 지원하는 곳마다 줄 하나(깃허브 → 깃랩 → 다른 Git 서버). 등록된 저장소는 주소의 호스트로 그 줄에 센다", () => {
  const g = need().hubTiles(IN({ repos: REPOS }));
  assert.deepEqual(g.code, [
    { key: "code:github", kind: "data", icon: "github", label: "깃허브", pane: "_git", word: "1개 연결됨", tone: "on" },
    { key: "code:gitlab", kind: "data", icon: "gitlab", label: "깃랩", pane: "_git", word: "1개 연결됨", tone: "on" },
    { key: "code:other", kind: "data", icon: "git", label: "다른 Git 서버", pane: "_git", word: "2개 연결됨", tone: "on" },
  ]);
  assert.equal(g.data, undefined, "«데이터 · 코드» 한 묶음이 아직 있다");
});
t("G2 ★ 저장소가 0개면 세 줄 전부 연결 전 — 못 읽었으면 못 읽음 줄 하나(등록 화면으로 가는 길은 남는다)", () => {
  assert.deepEqual(need().hubTiles(IN({ repos: [] })).code.map((x) => [x.key, x.tone, x.word]),
    [["code:github", "off", "연결 전"], ["code:gitlab", "off", "연결 전"], ["code:other", "off", "연결 전"]]);
  const unread = need().hubTiles(IN({ repos: null })).code;
  assert.deepEqual(unread.map((x) => [x.key, x.tone, x.pane]), [["code:_", "err", "_git"]]);
});
t("G3 ★ 경계 — 주소의 호스트로 가른다(경로 · 비슷한 이름에 속지 않는다)", () => {
  const h = need().codeHostOf;
  const want = [
    ["https://github.com/acme/web.git", "github"], ["git@github.com:acme/web.git", "github"], ["https://github.acme.test/a/b", "github"],
    ["HTTPS://GITHUB.COM/Acme/Web", "github"], ["https://someone:secret@github.com/a/b.git", "github"], ["github.com/acme/web", "github"],
    ["https://notgithub.com/a/b", "other"], ["https://mygithub.com/a/b", "other"], ["https://git.acme.test/github.com/b", "other"],
    ["https://gitlab.com/a/b", "gitlab"], ["ssh://git@gitlab.acme.test:2222/a/b.git", "gitlab"], ["https://my-gitlab.acme.test/a/b", "gitlab"],
    ["https://notgitlab.com/a/b", "other"], ["https://bitbucket.org/a/b", "other"], ["", "other"], [null, "other"], [undefined, "other"], ["   ", "other"],
  ];
  for (const [url, host] of want) assert.equal(h(url), host, String(url));
});
const DB = (driver, host) => ({ driver, host });
const DB_KEYS = ["db:postgres", "db:mysql", "db:rds", "db:supabase", "db:neon", "db:gcloud"];
const kind = (driver, host) => { const f = need().dbKindOf; assert.equal(typeof f, "function", "dbKindOf 가 없다 — 등록된 데이터베이스를 줄에 가르는 판정이 없다"); return f(driver, host); };
t("DK1 · DK2 회사 서버 이름 · IP 는 드라이버 줄이다", () => {
  assert.equal(kind("postgres", "db.internal.example.com"), "postgres");
  assert.equal(kind("mysql", "10.0.0.5"), "mysql");
});
t("DK3 Amazon RDS · Aurora 의 주소는 드라이버와 상관없이 그 줄이다 — 클러스터 · 인스턴스 · 중국 리전", () => {
  assert.equal(kind("mysql", "prod.cluster-ro-abc123.ap-northeast-2.rds.amazonaws.com"), "rds");
  assert.equal(kind("postgres", "pg1.abc123.us-east-1.rds.amazonaws.com"), "rds");
  assert.equal(kind("mysql", "m1.abc123.rds.cn-north-1.amazonaws.com.cn"), "rds");
  assert.equal(kind("postgres", "p1.abc123.rds.cn-northwest-1.amazonaws.com.cn"), "rds");
});
t("DK4 · DK5 · DK6 Supabase · Neon · Google Cloud SQL 의 주소는 그 줄이다", () => {
  assert.equal(kind("postgres", "db.abcdefgh.supabase.co"), "supabase");
  assert.equal(kind("postgres", "aws-0-ap-northeast-2.pooler.supabase.com"), "supabase");
  assert.equal(kind("postgres", "ep-cool-rain-1234.ap-southeast-1.aws.neon.tech"), "neon");
  assert.equal(kind("postgres", "abc123.asia-northeast3.sql.goog"), "gcloud");
});
t("DK7 ★ 호스트가 없으면(null · 빈 글 · 안 줌) 드라이버 줄이다", () => {
  for (const h of [null, undefined, "", "   "]) { assert.equal(kind("postgres", h), "postgres", String(h)); assert.equal(kind("mysql", h), "mysql", String(h)); }
  assert.equal(need().dbKindOf("postgres"), "postgres");
});
t("DK8 ★ 꼬리만 닮은 남의 도메인은 관리형 줄에 세지 않는다 — 점 경계로만 맞춘다", () => {
  for (const h of ["rds.amazonaws.com.evil.example", "notsupabase.co", "supabase.co.kr", "myneon.tech", "xsql.goog", "fakerds.amazonaws.com", "supabase.co.evil.example"]) {
    assert.equal(kind("postgres", h), "postgres", h);
  }
});
t("DK9 ★ 대문자 · 끝 점 · 포트가 붙어도 정리해서 맞춘다", () => {
  assert.equal(kind("postgres", "DB.ABCD.SUPABASE.CO"), "supabase");
  assert.equal(kind("postgres", "db.abcd.supabase.co."), "supabase");
  assert.equal(kind("mysql", "prod.abc.ap-northeast-2.rds.amazonaws.com:3306"), "rds");
  assert.equal(kind("postgres", "  ep-x.aws.neon.tech  "), "neon");
});
t("DK10 ★ 모르는 드라이버 · 드라이버 없음은 어느 줄도 아니다 — 호스트가 관리형이어도", () => {
  for (const d of ["oracle", "sqlite", "", null, undefined, "postgresql"]) assert.equal(kind(d, "x.abc.ap-northeast-2.rds.amazonaws.com"), null, String(d));
  assert.equal(kind("mssql", null), null);
});
t("DK11 드라이버의 대문자 · 앞뒤 빈칸은 정리한다", () => {
  assert.equal(kind("POSTGRES", "db.example.com"), "postgres");
  assert.equal(kind(" MySQL ", null), "mysql");
});
t("DK12 ★ 경계 — 꼬리와 정확히 같은 호스트는 그 줄이다", () => {
  assert.equal(kind("postgres", "supabase.co"), "supabase");
  assert.equal(kind("postgres", "neon.tech"), "neon");
  assert.equal(kind("mysql", "rds.amazonaws.com"), "rds");
});
t("DT1 ★ 등록 0곳 — 줄 6개가 정해진 차례로 서고 모두 연결 전이다", () => {
  assert.deepEqual(need().hubTiles(IN({ dbs: [], canDb: true })).db, [
    { key: "db:postgres", kind: "data", icon: "postgresql", label: "PostgreSQL", pane: "_db", word: "연결 전", tone: "off" },
    { key: "db:mysql", kind: "data", icon: "mysql", label: "MySQL", pane: "_db", word: "연결 전", tone: "off" },
    { key: "db:rds", kind: "data", icon: "aws", label: "Amazon RDS · Aurora", pane: "_db", word: "연결 전", tone: "off" },
    { key: "db:supabase", kind: "data", icon: "supabase", label: "Supabase", pane: "_db", word: "연결 전", tone: "off" },
    { key: "db:neon", kind: "data", icon: "neon", label: "Neon", pane: "_db", word: "연결 전", tone: "off" },
    { key: "db:gcloud", kind: "data", icon: "google-cloud", label: "Google Cloud SQL", pane: "_db", word: "연결 전", tone: "off" },
  ]);
});
t("DT2 섞어 4곳 — 한 곳은 한 줄에만 센다(관리형 주소면 그 줄 · 아니면 드라이버 줄). 센 합이 등록 수와 같다", () => {
  const d = need().hubTiles(IN({ canDb: true, dbs: [DB("postgres", "db.internal.example.com"), DB("postgres", "pg.abc.ap-northeast-2.rds.amazonaws.com"),
    DB("mysql", "my.cluster-abc.ap-northeast-2.rds.amazonaws.com"), DB("postgres", "db.abcd.supabase.co")] })).db;
  assert.deepEqual(d.map((x) => [x.key, x.tone, x.word]), [
    ["db:postgres", "on", "1곳 연결됨"], ["db:mysql", "off", "연결 전"], ["db:rds", "on", "2곳 연결됨"],
    ["db:supabase", "on", "1곳 연결됨"], ["db:neon", "off", "연결 전"], ["db:gcloud", "off", "연결 전"]]);
  assert.equal(d.reduce((n, x) => n + (Number.parseInt(x.word, 10) || 0), 0), 4, "한 곳을 두 줄에 셌거나 빠뜨렸다");
});
t("DT3 ★ 모르는 드라이버 · 빈 행만 있으면 모두 연결 전이다 — 예외도 없다", () => {
  const d = need().hubTiles(IN({ canDb: true, dbs: [DB("oracle", "x.rds.amazonaws.com"), DB("", null), {}, null] })).db;
  assert.deepEqual(d.map((x) => [x.key, x.tone]), DB_KEYS.map((k) => [k, "off"]));
});
t("DT4 · DT5 ★ 못 읽었으면 못 읽음 줄 하나 · 관리자가 아니면 묶음이 없다", () => {
  assert.deepEqual(need().hubTiles(IN({ dbs: null, canDb: true })).db.map((x) => [x.key, x.tone, x.pane]), [["db:_", "err", "_db"]]);
  assert.deepEqual(need().hubTiles(IN({ dbs: [DB("postgres", null)], canDb: false })).db, [], "등록할 수 없는 사람에게 데이터베이스 줄이 선다");
  assert.deepEqual(need().hubTiles(IN({ dbs: null, canDb: false })).db, []);
});
t("H7 ★ 같은 모양 — AI 계정 · 외부 앱 · 코드 저장소 · 데이터베이스의 줄이 전부 같은 일곱 칸이고 열쇠가 겹치지 않는다", () => {
  const g = need().hubTiles(IN({ ai: AI, apps: APPS, repos: REPOS, dbs: [DB("mysql", null)], canDb: true }));
  assert.deepEqual(Object.keys(g).sort(), ["ai", "apps", "code", "db"]);
  const all = [...g.ai, ...g.apps, ...g.code, ...g.db];
  assert.equal(all.length, 3 + 7 + 3 + 6);
  for (const x of all) assert.deepEqual(Object.keys(x).sort(), ["icon", "key", "kind", "label", "pane", "tone", "word"], x.key);
  assert.equal(new Set(all.map((x) => x.key)).size, all.length, "줄의 열쇠가 겹친다");
  for (const x of [...g.code, ...g.db]) assert.ok(x.icon && x.icon !== "repo" && x.icon !== "db", `${x.key} — 그 서비스의 로고가 아니다`);
});
t("C 연결된 수 — 연결됨(on)만 센다. 코드 저장소와 데이터베이스는 한 수(data)다", () => {
  const g = need().hubTiles(IN({ ai: AI, apps: APPS, repos: REPOS, dbs: [DB("mysql", null)], canDb: true }));
  assert.deepEqual(need().hubCounts(g), { ai: 1, apps: 2, data: 4 });
  assert.deepEqual(need().hubCounts(need().hubTiles(IN({ ai: null, apps: null, repos: null, dbs: null, canDb: true }))), { ai: 0, apps: 0, data: 0 });
});

t("P1 ★ _ai · _git 는 늘 열린다. _db 는 그 묶음이 있을 때만 — 권한 없는 사람이 주소로 들어와도 열지 않는다", () => {
  const member = need().hubTiles(IN({ ai: AI, apps: APPS })), admin = need().hubTiles(IN({ ai: AI, apps: APPS, canDb: true }));
  assert.equal(need().hubPane("_ai", member), "_ai"); assert.equal(need().hubPane("_git", member), "_git");
  assert.equal(need().hubPane("_git", need().hubTiles(IN({ repos: null }))), "_git");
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

t("V1 고른 것이 없으면 지금 단계의 목록이다", () => {
  assert.deepEqual(need().hubView(null, "ai"), { stage: "ai", detail: null });
  assert.deepEqual(need().hubView(null, "apps"), { stage: "apps", detail: null });
});
t("V2 _ai 는 어느 단계에서든 AI 단계의 목록이다(상세가 따로 없다)", () => {
  assert.deepEqual(need().hubView("_ai", "apps"), { stage: "ai", detail: null });
  assert.deepEqual(need().hubView("_ai", "ai"), { stage: "ai", detail: null });
});
t("V3 ★ 앱 키는 그 앱의 상세다 — AI 단계에 있었어도 단계가 앱으로 맞춰진다", () => {
  assert.deepEqual(need().hubView("slack", "ai"), { stage: "apps", detail: "slack" });
});
t("V4 _git · _db 는 그것의 상세다(앱 단계)", () => {
  assert.deepEqual(need().hubView("_git", "ai"), { stage: "apps", detail: "_git" });
  assert.deepEqual(need().hubView("_db", "apps"), { stage: "apps", detail: "_db" });
});
t("V5 ★ 빈 글 · undefined 는 고른 것 없음과 같다", () => {
  assert.deepEqual(need().hubView("", "apps"), { stage: "apps", detail: null });
  assert.deepEqual(need().hubView(undefined, "ai"), { stage: "ai", detail: null });
});

t("T1 AI 단계 · 연결된 AI 0 → 건너뛰기(주 단추가 아니다)", () => assert.deepEqual(need().stageAction("ai", 0), { kind: "skip", primary: false }));
t("T2 ★ 경계 — 연결된 AI 가 정확히 1 이면 다음(주 단추)", () => assert.deepEqual(need().stageAction("ai", 1), { kind: "next", primary: true }));
t("T3 연결된 AI 2 → 다음", () => assert.deepEqual(need().stageAction("ai", 2), { kind: "next", primary: true }));
t("T4 앱 단계는 AI 수와 상관없이 끝내기(주 단추)", () => {
  assert.deepEqual(need().stageAction("apps", 0), { kind: "finish", primary: true });
  assert.deepEqual(need().stageAction("apps", 1), { kind: "finish", primary: true });
});
t("T5 ★ AI 수를 모르면(NaN · 음수 · undefined) 0 으로 본다", () => {
  for (const n of [NaN, -1, undefined, null]) assert.deepEqual(need().stageAction("ai", n), { kind: "skip", primary: false }, String(n));
});

t("Q1 단계 표시 — AI 단계 · 아무것도 연결 안 됨: 차례는 늘 AI → 외부 앱", () => {
  assert.deepEqual(need().hubSteps("ai", { ai: 0, apps: 0, data: 0 }), [{ stage: "ai", current: true, done: false }, { stage: "apps", current: false, done: false }]);
});
t("Q2 AI 가 하나 연결되면 첫 단계가 «됨» 이다", () => {
  assert.deepEqual(need().hubSteps("ai", { ai: 1, apps: 0, data: 0 })[0], { stage: "ai", current: true, done: true });
});
t("Q3 ★ 지나쳤다고 «됨» 으로 치지 않는다 — 앱 단계에 와 있어도 AI 가 0 이면 첫 단계는 안 됨", () => {
  assert.deepEqual(need().hubSteps("apps", { ai: 0, apps: 0, data: 0 }), [{ stage: "ai", current: false, done: false }, { stage: "apps", current: true, done: false }]);
});
t("Q4 둘째 단계는 코드 저장소 · 데이터베이스가 연결돼도 «됨» 이다 — 모르는 수(NaN)는 0 으로 본다", () => {
  assert.deepEqual(need().hubSteps("apps", { ai: 1, apps: 0, data: 1 }), [{ stage: "ai", current: false, done: true }, { stage: "apps", current: true, done: true }]);
  assert.equal(need().hubSteps("apps", { ai: NaN, apps: NaN, data: NaN }).some((s) => s.done), false);
});

t("R1 앱 · 연결됨 — 오른쪽 «연결됨», 어떻게 연결됐는지가 따로 있으면 아랫줄에", () => {
  assert.deepEqual(need().rowFace(tile({ tone: "on", word: "앱으로 모으는 중" })), { act: "연결됨", kind: "ok", sub: "앱으로 모으는 중" });
  assert.deepEqual(need().rowFace(tile({ tone: "on", word: "연결됨" })), { act: "연결됨", kind: "ok", sub: "" });
});
t("R2 앱 · 하나만 더 — «확인 필요» 와 무엇이 남았는지", () => {
  assert.deepEqual(need().rowFace(tile({ tone: "half", word: "연결됨 — 무엇을 모을지만 정하면 돼요" })), { act: "확인 필요", kind: "warn", sub: "연결됨 — 무엇을 모을지만 정하면 돼요" });
});
t("R3 ★ 앱 · 연결 전 — «연결» 하나. 긴 준비 말을 줄에 싣지 않는다", () => {
  assert.deepEqual(need().rowFace(tile({ tone: "off", word: "아직 연결 전 — 계정으로 한 번 허용하면 돼요" })), { act: "연결", kind: "go", sub: "" });
  assert.deepEqual(need().rowFace(tile({ tone: "unknown", word: "눌러서 확인" })), { act: "연결", kind: "go", sub: "" });
});
t("R4 앱 · 준비 필요 — 오른쪽 없이 그 말만", () => {
  assert.deepEqual(need().rowFace(tile({ tone: "soon", word: "관리자가 라이블리 앱을 먼저 등록해야 해요" })), { act: "", kind: "none", sub: "관리자가 라이블리 앱을 먼저 등록해야 해요" });
});
t("R5 못 읽음 — 오른쪽 없이 그 말만(누를 곳이 없는 연결 전 줄도 단추를 세우지 않는다)", () => {
  assert.deepEqual(need().rowFace(tile({ tone: "err", word: "상태를 불러오지 못했어요", pane: "" })), { act: "", kind: "none", sub: "상태를 불러오지 못했어요" });
  assert.deepEqual(need().rowFace(tile({ tone: "off", word: "연결 전", pane: "" })), { act: "", kind: "none", sub: "연결 전" });
});
t("R6 코드 저장소 · 데이터베이스의 연결됨은 수가 곧 상태다", () => {
  const g = need().hubTiles(IN({ repos: REPOS, dbs: [DB("mysql", null)], canDb: true }));
  assert.deepEqual(need().rowFace(g.code[2]), { act: "2개 연결됨", kind: "ok", sub: "" });
  assert.deepEqual(need().rowFace(g.db[1]), { act: "1곳 연결됨", kind: "ok", sub: "" });
});
t("R7 코드 저장소 · 데이터베이스 — 연결 전은 «연결», 못 읽음은 그 말만", () => {
  assert.deepEqual(need().rowFace(need().hubTiles(IN({ repos: [] })).code[0]), { act: "연결", kind: "go", sub: "" });
  assert.deepEqual(need().rowFace(need().hubTiles(IN({ repos: null })).code[0]), { act: "", kind: "none", sub: "상태를 불러오지 못했어요" });
});

t("W1 [연결] — 앱 줄 · 연결된 AI 1 · AI 가 조작할 브라우저 있음 → 세션에 맡긴다", () => {
  assert.equal(need().connectWay({ kind: "app" }, { aiOn: 1, canDrive: true }), "session");
  assert.equal(need().connectWay({ kind: "app" }, { aiOn: 3, canDrive: true }), "session");
});
t("W2 ★ 연결된 AI 가 0 이면 세션을 열지 않고 AI 계정부터", () => assert.equal(need().connectWay({ kind: "app" }, { aiOn: 0, canDrive: true }), "need-ai"));
t("W3 ★ AI 가 조작할 브라우저가 없으면(브라우저로 연 웹) 그 줄의 상세 — AI 수와 상관없다", () => {
  assert.equal(need().connectWay({ kind: "app" }, { aiOn: 1, canDrive: false }), "detail");
  assert.equal(need().connectWay({ kind: "app" }, { aiOn: 0, canDrive: false }), "detail");
});
t("W4 ★ 앱이 아닌 줄(코드 저장소 · 데이터베이스)은 늘 상세다 — 세션에 맡기지 않는다", () => {
  assert.equal(need().connectWay({ kind: "data" }, { aiOn: 1, canDrive: true }), "detail");
  assert.equal(need().connectWay({ kind: "data" }, { aiOn: 0, canDrive: true }), "detail");
});
t("W5 ★ AI 수를 모르면(NaN · 음수 · undefined) 연결된 것이 없다고 본다", () => {
  for (const n of [NaN, -1, undefined]) assert.equal(need().connectWay({ kind: "app" }, { aiOn: n, canDrive: true }), "need-ai", String(n));
});
t("Y 세션에 넣을 말 — 앱 이름을 싣는다. 이름이 비면 앱을 정하지 않은 말이다", () => {
  //  B8(#5965) — 첫 말이 «브라우저를 직접 조작해서» 를 말한다(연결 스킬이 낡은 판이어도 AI 가 브라우저부터 쓰게).
  const HOW = "옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.";
  assert.equal(need().connectSay("슬랙"), "라이블리 liv-connect 스킬로 슬랙 연결해 줘. " + HOW);
  assert.equal(need().connectSay("  노션 "), "라이블리 liv-connect 스킬로 노션 연결해 줘. " + HOW);
  for (const none of ["", "   ", null, undefined]) assert.equal(need().connectSay(none), "라이블리 liv-connect 스킬로 외부 앱 연결 도와줘. " + HOW, JSON.stringify(none));
});

const TL = [tile({ key: "app:a", tone: "off" }), tile({ key: "app:b", tone: "off" }), tile({ key: "app:c", tone: "on" })];
t("K1 맡긴 차례 — 맨 앞이 연결 중, 그 뒤는 다음 차례", () => {
  assert.deepEqual(need().runFaces(["app:a", "app:b"], TL, false), { queue: ["app:a", "app:b"], faces: { "app:a": "doing", "app:b": "next" } });
});
t("K2 ★ 연결된 줄은 차례에서 빠지고 다음 줄이 연결 중이 된다", () => {
  assert.deepEqual(need().runFaces(["app:c", "app:b"], TL, false), { queue: ["app:b"], faces: { "app:b": "doing" } });
});
t("K3 ★ 빈 차례 · 목록에 없는 열쇠 · 겹친 열쇠 — 표시가 없거나 한 번만 센다", () => {
  assert.deepEqual(need().runFaces([], TL, false), { queue: [], faces: {} });
  assert.deepEqual(need().runFaces(["app:zzz"], TL, true), { queue: [], faces: {} });
  assert.deepEqual(need().runFaces(["app:a", "app:a", "app:b"], TL, false).queue, ["app:a", "app:b"]);
  assert.deepEqual(need().runFaces(["app:a"], [], false), { queue: [], faces: {} });
});
t("K4 브라우저가 사람에게 넘긴 동안 — 맨 앞이 내 차례, 뒤는 그대로 다음 차례", () => {
  assert.deepEqual(need().runFaces(["app:a", "app:b"], TL, true).faces, { "app:a": "turn", "app:b": "next" });
});

const ai = (tone, label) => ({ key: "ai:" + label, kind: "ai", icon: label, label, word: "", tone, pane: "_ai" });
t("N1 평상시 AI 계정 — 일부만 연결됐으면 나머지를 접는다(접힌 것의 이름을 준다)", () => {
  assert.deepEqual(need().aiFold([ai("on", "Claude"), ai("off", "ChatGPT"), ai("unknown", "Cursor")]), { fold: true, rest: ["ChatGPT", "Cursor"] });
});
t("N2 ★ 연결된 것이 0 이면 접지 않는다 — 연결할 것이 안 보이면 안 된다", () => {
  assert.deepEqual(need().aiFold([ai("off", "Claude"), ai("off", "ChatGPT")]), { fold: false, rest: [] });
});
t("N3 전부 연결됐거나 줄이 없으면 접을 것이 없다 — 못 읽음 줄은 접지 않는다", () => {
  assert.deepEqual(need().aiFold([ai("on", "Claude"), ai("on", "ChatGPT")]), { fold: false, rest: [] });
  assert.deepEqual(need().aiFold([]), { fold: false, rest: [] });
  assert.deepEqual(need().aiFold([ai("on", "Claude"), ai("err", "AI 계정")]), { fold: false, rest: [] });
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
t("A3 ★ 연결 상태를 못 읽었으면 내 연결 표의 앱으로 줄을 세운다 — 연결 안 된 앱을 «연결 전» 이라고 단정하지 않는다", () => {
  const r = need().hubApps(null, MINE);
  assert.deepEqual(r.map((x) => [x.app, x.bucket]), [["slack", "on"], ["asana", "on"], ["hubspot", "off"], ["jira", "off"]]);
  assert.equal(r[0].word, "내 계정으로 연결됨");
  for (const x of r.filter((y) => y.bucket === "off")) assert.notEqual(x.word, "연결 전", x.app);
});
t("A4 둘 다 못 읽었으면 null — 못 읽음 줄이 선다", () => {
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
