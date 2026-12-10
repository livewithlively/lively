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
//  ── 2026-12-09 원준(고르기 · 차례 · 연결됨이 앞선다) ──
//  CA  깃허브 · 깃랩은 코드 저장소에만 (CA1 앱 상태가 있으면 코드 줄이 앱 줄 · 외부 앱에서 빠짐  CA2 등록 저장소 → 연결됨  CA3 ★ 저장소 못 읽음  CA4 주소)
//  LK  연결이 끝났나(appLinked) — LK1 이어진 길 · LK2 끝이 아닌 길 · LK3 ★ 못 읽음  LK4 ★ 슬랙 set_scope(half) → 끝 · 얼굴 없음(실서비스 버그)
//  PK  고를 수 있나 (PK1 연결 전 앱 · PK2 ★ 연결됨 · 준비 필요 · 못 읽음 · 데이터 줄은 아님)
//  ST  자료 정리 승인을 둘까 (ST1 필요 · 클로드 로그인 · 승인 없음 → Claude  ST2 ★ 승인 있음 · 필요 없음 · 모름 → 없음  ST3 승인 못 하는 AI 만 → 없음)
//  PL  차례 = 승인 칸(있으면) → 고른 줄   SY 넣을 말(자료 정리 승인)
//  SF  (#6015 · 2026-12-10 원준) 끝내기 전에 받아 둘 승인이 남았나 — SF1 남음 · 빈 차례 → 그 AI  SF2 ★ 남은 승인 없음(null)  SF3 ★ 세션에 맡길 길 없음
//      SF4 ★ 경계 — 차례에 승인 칸이 정확히 하나  SF5 앱 칸만 있는 차례 → 그 AI  SF6 ★ 이미 한 번 맡겼다  SF7 승인 칸이 맨 앞이 아닐 때
//  RB  한 번에 하나 — RB1 처음엔 맨 앞에 말  RB2 ★ 앞 칸이 안 끝났으면 다음 말 없음  RB3 끝나면 다음 칸 · 앞 칸이 알림 재료  RB4 건너뛰기  RB5 전부 끝  RB6 넘김 = 내 차례  RB7 ★ 미리 끝난 칸은 건너간다
//  RN  알림 한 줄 · RH 머리 한 줄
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
  assert.deepEqual(g.apps.map((x) => x.pane), ["google", "slack", "clickup", "notion", "linear", "figma"]);
  assert.deepEqual(g.apps.map((x) => x.tone), ["half", "on", "on", "off", "off", "err"]);
  assert.deepEqual(g.apps[0], { key: "app:google", kind: "app", icon: "google", label: "Google", word: "하나만 더 하면 돼요", tone: "half", pane: "google", linked: false });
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
  //  깃허브는 코드 저장소 묶음에만 선다(CA) — 외부 앱은 6줄.
  assert.equal(all.length, 3 + 6 + 3 + 6);
  //  앱 줄만 «연결이 끝났나»(linked) 칸을 더 갖는다.
  for (const x of all) assert.deepEqual(Object.keys(x).sort(), ["icon", "key", "kind", "label", "pane", "tone", "word", ...(x.kind === "app" ? ["linked"] : [])].sort(), x.key);
  assert.equal(new Set(all.map((x) => x.key)).size, all.length, "줄의 열쇠가 겹친다");
  for (const x of [...g.code, ...g.db]) assert.ok(x.icon && x.icon !== "repo" && x.icon !== "db", `${x.key} — 그 서비스의 로고가 아니다`);
});
t("C 연결된 수 — 연결됨(on)만 센다. 코드 저장소와 데이터베이스는 한 수(data)다", () => {
  const g = need().hubTiles(IN({ ai: AI, apps: APPS, repos: REPOS, dbs: [DB("mysql", null)], canDb: true }));
  assert.deepEqual(need().hubCounts(g), { ai: 1, apps: 2, data: 4 }, "깃허브 줄은 저장소가 있어 연결됨 — data 로 센다");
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

// ── 2026-12-10 원준 «AI 계정 -> 외부 앱 … 그 앞에 파일 업로드 하는 경로도» — 단계가 셋이다 ──
t("FN1 다음 단계 — 파일 올리기 → AI 계정 → 외부 앱. 마지막 단계는 그대로다", () => {
  assert.deepEqual(need().HUB_STAGES, ["files", "ai", "apps"]);
  assert.equal(need().nextStage("files"), "ai"); assert.equal(need().nextStage("ai"), "apps"); assert.equal(need().nextStage("apps"), "apps");
});
t("FI1 ★ 처음 설 단계 — 올린 것이 없으면 파일 올리기, 정확히 1 이면(경계) AI 계정. 모르는 수는 올린 것 없음", () => {
  assert.equal(need().firstStage(0), "files"); assert.equal(need().firstStage(1), "ai"); assert.equal(need().firstStage(7), "ai");
  for (const n of [NaN, -1, undefined, null]) assert.equal(need().firstStage(n), "files", String(n));
});
t("FV1 고른 것이 없으면 파일 올리기 단계에서도 그 단계 그대로다", () => {
  assert.deepEqual(need().hubView(null, "files"), { stage: "files", detail: null });
  assert.deepEqual(need().hubView("", "files"), { stage: "files", detail: null });
});
t("FV2 파일 올리기 단계에서 _ai 는 AI 단계, 앱 키는 그 앱의 상세다", () => {
  assert.deepEqual(need().hubView("_ai", "files"), { stage: "ai", detail: null });
  assert.deepEqual(need().hubView("slack", "files"), { stage: "apps", detail: "slack" });
});
t("FA1 파일 올리기 단계 · 올린 것 0 → 건너뛰기(주 단추가 아니다) — 연결된 AI 가 있어도 그렇다", () => {
  assert.deepEqual(need().stageAction("files", 0, 0), { kind: "skip", primary: false });
  assert.deepEqual(need().stageAction("files", 3, 0), { kind: "skip", primary: false });
});
t("FA2 ★ 경계 — 올린 것이 정확히 1 이면 다음(주 단추)", () => assert.deepEqual(need().stageAction("files", 0, 1), { kind: "next", primary: true }));
t("FA3 ★ 올린 수를 모르면(NaN · 음수 · 없음) 0 으로 본다 — 연결된 AI 수로 정하지 않는다", () => {
  for (const n of [NaN, -1, undefined]) assert.deepEqual(need().stageAction("files", 3, n), { kind: "skip", primary: false }, String(n));
});
t("FA4 AI · 앱 단계의 단추는 올린 수와 무관하다", () => {
  assert.deepEqual(need().stageAction("ai", 0, 5), { kind: "skip", primary: false });
  assert.deepEqual(need().stageAction("ai", 1, 0), { kind: "next", primary: true });
  assert.deepEqual(need().stageAction("apps", 0, 5), { kind: "finish", primary: true });
});
t("FS1 단계 표시 — 셋(파일 올리기 → AI 계정 → 외부 앱). 파일 단계에 서 있고 아무것도 안 됐다", () => {
  assert.deepEqual(need().hubSteps("files", { ai: 0, apps: 0, data: 0, files: 0 }),
    [{ stage: "files", current: true, done: false }, { stage: "ai", current: false, done: false }, { stage: "apps", current: false, done: false }]);
});
t("FS2 ★ 경계 — 올린 것이 정확히 1 이면 파일 단계가 «됨» 이다(지나쳐 있어도)", () => {
  assert.deepEqual(need().hubSteps("ai", { ai: 0, apps: 0, data: 0, files: 1 })[0], { stage: "files", current: false, done: true });
});
t("FS3 ★ 올린 수를 모르면(없음 · NaN · 음수) 파일 단계는 «됨» 이 아니다", () => {
  for (const files of [undefined, NaN, -2]) assert.equal(need().hubSteps("ai", { ai: 1, apps: 1, data: 0, files })[0].done, false, String(files));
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

t("Q1 단계 표시 — AI 단계 · 아무것도 연결 안 됨: 파일 올리기 뒤의 차례는 늘 AI → 외부 앱", () => {
  assert.deepEqual(need().hubSteps("ai", { ai: 0, apps: 0, data: 0 }).slice(1), [{ stage: "ai", current: true, done: false }, { stage: "apps", current: false, done: false }]);
});
t("Q2 AI 가 하나 연결되면 AI 단계가 «됨» 이다", () => {
  assert.deepEqual(need().hubSteps("ai", { ai: 1, apps: 0, data: 0 })[1], { stage: "ai", current: true, done: true });
});
t("Q3 ★ 지나쳤다고 «됨» 으로 치지 않는다 — 앱 단계에 와 있어도 AI 가 0 이면 첫 단계는 안 됨", () => {
  assert.deepEqual(need().hubSteps("apps", { ai: 0, apps: 0, data: 0 }).slice(1), [{ stage: "ai", current: false, done: false }, { stage: "apps", current: true, done: false }]);
});
t("Q4 둘째 단계는 코드 저장소 · 데이터베이스가 연결돼도 «됨» 이다 — 모르는 수(NaN)는 0 으로 본다", () => {
  assert.deepEqual(need().hubSteps("apps", { ai: 1, apps: 0, data: 1 }).slice(1), [{ stage: "ai", current: false, done: true }, { stage: "apps", current: true, done: true }]);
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
//  (#5999 · 2026-12-10 상민 «모든 외부 앱 + 코드 저장소 + DB 에 대해 사람이 할 일 없게») — 종전 W4 «앱이 아닌 줄은 늘 상세» 를 갈음한다.
t("W4 ★ 평상시에는 코드 저장소 · 데이터베이스 줄도 세션에 맡긴다 — AI 가 없으면 AI 계정부터 · 브라우저가 없으면 상세", () => {
  const git = { kind: "data", pane: "_git" }, db = { kind: "data", pane: "_db" };
  assert.equal(need().connectWay(git, { aiOn: 1, canDrive: true }), "session");
  assert.equal(need().connectWay(git, { aiOn: 0, canDrive: true }), "need-ai");
  assert.equal(need().connectWay(git, { aiOn: 1, canDrive: false }), "detail");
  assert.equal(need().connectWay(db, { aiOn: 1, canDrive: true }), "session");
  assert.equal(need().connectWay(db, { aiOn: 0, canDrive: true }), "need-ai");
  assert.equal(need().connectWay(db, { aiOn: 1, canDrive: false }), "detail");
  assert.equal(need().connectWay(db, { aiOn: 1, canDrive: true, onboarding: true }), "detail", "처음 설정의 데이터베이스 줄이 세션으로 간다");
  assert.equal(need().connectWay({ kind: "data" }, { aiOn: 1, canDrive: true }), "detail", "어느 묶음인지 모르는 데이터 줄은 상세");
});
t("W5 처음 설정의 데이터 줄은 종전대로 상세다 — 그 화면의 고르기 · 차례는 앱 줄만 다룬다 · AI 계정 줄은 어디서나 상세", () => {
  assert.equal(need().connectWay({ kind: "data", pane: "_git" }, { aiOn: 1, canDrive: true, onboarding: true }), "detail");
  assert.equal(need().connectWay({ kind: "app" }, { aiOn: 1, canDrive: true, onboarding: true }), "session");
  assert.equal(need().connectWay({ kind: "ai" }, { aiOn: 1, canDrive: true }), "detail");
});
t("W6 데이터 줄을 맡기는 말 — 스킬 이름과 그 줄의 이름을 싣는다 · 이름이 없어도 스킬은 부른다", () => {
  const db = need().connectSayData("db", "Supabase"), git = need().connectSayData("git", "다른 Git 서버");
  assert.ok(db.includes("liv-connect-db") && db.includes("Supabase"), db);
  assert.ok(git.includes("liv-connect-git") && git.includes("다른 Git 서버"), git);
  assert.ok(need().connectSayData("db", "").includes("liv-connect-db"));
  assert.ok(!db.includes("liv-connect-git") && !git.includes("liv-connect-db"));
  for (const x of [db, git]) assert.ok(x.includes("브라우저"), "브라우저로 대신 한다는 말이 빠졌다");
});
t("W7 ★ 데이터 줄의 차례 칸 — 묶음(db · git)과 맡길 때의 글을 싣고, 말도 그 묶음의 스킬로 간다", () => {
  const g = need().hubTiles(IN({ apps: [], repos: [], canDb: true, dbs: [{ driver: "postgres", host: "db.abc.supabase.co" }] }));
  const supa = g.db.find((x) => x.key === "db:supabase"), pg = g.db.find((x) => x.key === "db:postgres"), other = g.code.find((x) => x.key === "code:other");
  const plan = need().runPlan(null, [supa, pg, other]);
  assert.deepEqual(plan.map((x) => [x.key, x.kind, x.from]), [["db:supabase", "db", "1곳 연결됨"], ["db:postgres", "db", "연결 전"], ["code:other", "git", "연결 전"]]);
  assert.ok(need().planSay(plan[0]).includes("liv-connect-db"));
  assert.ok(need().planSay(plan[2]).includes("liv-connect-git"));
  //  앱 줄은 종전 그대로(from 없음).
  assert.deepEqual(need().runPlan(null, [{ key: "app:slack", label: "슬랙", icon: "slack", kind: "app", pane: "slack", word: "x" }]), [{ key: "app:slack", kind: "app", label: "슬랙", icon: "slack" }]);
});
t("W8 ★ 데이터 칸의 끝 — 연결됨이고 맡길 때의 글과 달라져야 끝이다(이미 한 곳 있는 줄에 하나 더 맡겨도 곧바로 끝나지 않는다)", () => {
  const it = { key: "db:supabase", kind: "db", label: "Supabase", icon: "supabase", from: "1곳 연결됨" };
  assert.equal(need().planItemDone(it, [{ key: "db:supabase", tone: "on", word: "1곳 연결됨" }], null), false, "★ 글이 그대로인데 끝났다고 한다");
  assert.equal(need().planItemDone({ ...it, from: "2곳 연결됨" }, [{ key: "db:supabase", tone: "on", word: "1곳 연결됨" }], null), false, "★ 줄어든 것을 끝으로 친다(누가 하나를 지웠다)");
  assert.equal(need().planItemDone({ key: "code:other", kind: "git", label: "x", icon: "git", from: "저장소 9개" }, [{ key: "code:other", tone: "on", word: "저장소 10개" }], null), true, "두 자리 수를 못 센다");
  assert.equal(need().planItemDone(it, [{ key: "db:supabase", tone: "on", word: "2곳 연결됨" }], null), true);
  const fresh = { ...it, from: "연결 전" };
  assert.equal(need().planItemDone(fresh, [{ key: "db:supabase", tone: "off", word: "연결 전" }], null), false);
  assert.equal(need().planItemDone(fresh, [{ key: "db:supabase", tone: "on", word: "1곳 연결됨" }], null), true);
  assert.equal(need().planItemDone(fresh, [], null), false, "줄이 사라졌는데 끝났다고 한다");
});
t("W10 ★ 상세의 [연결] 을 세션에 맡길까 — 평상시이고 맡길 수 있는 줄일 때만. 처음 설정에서는 앱 줄도 맡기지 않는다(고르기 → 창 → 차례를 건너뛰지 않는다)", () => {
  const app = { kind: "app", pane: "slack" }, git = { kind: "data", pane: "_git" }, db = { kind: "data", pane: "_db" };
  const on = { aiOn: 1, canDrive: true };
  assert.equal(need().detailHandsOff(app, on), true); assert.equal(need().detailHandsOff(git, on), true);
  assert.equal(need().detailHandsOff(app, { ...on, aiOn: 0 }), true, "AI 가 없으면 AI 계정부터 — 그것도 맡기는 길이다");
  assert.equal(need().detailHandsOff(app, { ...on, onboarding: true }), false, "★ 처음 설정의 상세가 세션을 바로 연다");
  assert.equal(need().detailHandsOff(git, { ...on, onboarding: true }), false);
  assert.equal(need().detailHandsOff(db, on), true); assert.equal(need().detailHandsOff(db, { ...on, onboarding: true }), false);
  assert.equal(need().detailHandsOff(app, { aiOn: 1, canDrive: false }), false);
  assert.equal(need().detailHandsOff(null, on), false);
});
t("W11 줄을 모르고 맡길 때(묶음 이름)는 이름 없는 말이다 · 줄 글의 수 읽기", () => {
  assert.equal(need().connectSayData("git", need().DATA_GROUP_LABEL.git), need().connectSayData("git", ""));
  assert.ok(!need().connectSayData("git", "코드 저장소").includes("코드 저장소의"));
  assert.deepEqual(["연결 전", "1곳 연결됨", "저장소 12개", "", null].map((w) => need().tileCount(w)), [0, 1, 12, 0, 0]);
});
t("W9 데이터 칸도 목록에 «연결 중» 얼굴이 선다(아직 연결 전인 줄) — 승인 칸은 줄이 없다", () => {
  const steps = [{ item: { key: "seat:claude", kind: "seat", label: "Claude", icon: "claude" }, state: "done" }, { item: { key: "db:neon", kind: "db", label: "Neon", icon: "neon", from: "연결 전" }, state: "doing" },
    { item: { key: "code:other", kind: "git", label: "다른 Git 서버", icon: "git", from: "연결 전" }, state: "wait" }];
  assert.deepEqual(need().planFaces(steps, [{ key: "db:neon", tone: "off" }, { key: "code:other", tone: "off" }]), { "db:neon": "doing", "code:other": "next" });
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

const TL = [tile({ key: "app:a", tone: "off", linked: false }), tile({ key: "app:b", tone: "off", linked: false }), tile({ key: "app:c", tone: "on", linked: true })];
const P = (key, kind, label, icon) => ({ key, kind: kind || "app", label: label || key, icon: icon || key });
const board = (plan, done, skip, sent, handoff) => need().runBoard(plan, { done: (k) => (done || []).includes(k), skipped: (k) => (skip || []).includes(k), sent: sent ?? null, handoff: !!handoff });
const PLAN = [P("seat:claude", "seat", "Claude", "claude"), P("app:slack", "app", "슬랙", "slack"), P("app:notion", "app", "노션", "notion")];
t("K1 목록의 줄 얼굴 — 차례 맨 앞 = 연결 중, 그 뒤 = 다음 차례(승인 칸은 줄이 없다)", () => {
  const b = board([P("seat:claude", "seat"), P("app:a"), P("app:b")], [], [], null, false);
  assert.deepEqual(need().planFaces(b.steps, TL), { "app:a": "next", "app:b": "next" });
  const b2 = board([P("app:a"), P("app:b")], [], [], "app:a", false);
  assert.deepEqual(need().planFaces(b2.steps, TL), { "app:a": "doing", "app:b": "next" });
});
t("K2 ★ 연결된 줄은 얼굴이 없다 — 차례에 남아 있어도 연결됨이 앞선다", () => {
  const b = board([P("app:c"), P("app:b")], [], [], "app:c", false);
  assert.deepEqual(need().planFaces(b.steps, TL), { "app:b": "next" });
});
t("K3 ★ 빈 차례 · 끝난 칸 · 건너뛴 칸 — 얼굴이 없다", () => {
  assert.deepEqual(need().planFaces(board([], [], [], null).steps, TL), {});
  assert.deepEqual(need().planFaces(board([P("app:a"), P("app:b")], ["app:a"], ["app:b"], "app:b").steps, TL), {});
});
t("K4 브라우저가 사람에게 넘긴 동안 — 맨 앞이 내 차례, 뒤는 그대로 다음 차례", () => {
  assert.deepEqual(need().planFaces(board([P("app:a"), P("app:b")], [], [], "app:a", true).steps, TL), { "app:a": "turn", "app:b": "next" });
});

const R = (kind, state) => ({ kind, state });
const LKA = (routes, extra) => ({ routes, recommended: 0, app_ready: true, ...(extra || {}) });
t("LK1 연결이 끝났다 — 모으는 중(멈췄어도) · Claude 커넥터 연결됨 · 무엇을 모을지만 남음 · 수집은 관리자가 켬(토큰 · 준비된 앱)", () => {
  const f = need().appLinked;
  for (const a of [LKA([R("app", "collecting")]), LKA([R("app", "set_scope")]), LKA([R("app", "connect"), R("ai", "connected")]), LKA([R("token", "set_scope")]),
    LKA([R("app", "collecting")], { recommended: 0 }), LKA([R("token", "ask_admin")]), LKA([R("app", "ask_admin")], { app_ready: true }), LKA([R("app", "preparing"), R("token", "collecting")])]) {
    assert.equal(f(a), true, JSON.stringify(a.routes));
  }
});
t("LK2 ★ 끝이 아니다 — 연결 전 · 다시 로그인 · 준비 중 · 앱 등록 · 관리자가 앱부터 등록(앱 준비 안 됨) · 꺼짐", () => {
  const f = need().appLinked;
  for (const a of [LKA([R("app", "connect")]), LKA([R("ai", "reconnect")]), LKA([R("app", "preparing")]), LKA([R("app", "register")]),
    LKA([R("app", "ask_admin")], { app_ready: false }), LKA([R("ai", "off")]), LKA([])]) {
    assert.equal(f(a), false, JSON.stringify(a.routes));
  }
});
t("LK3 ★ 못 읽음 — 오류 · 길 없음(null) · 빈 값은 끝이 아니다(던지지 않는다)", () => {
  const f = need().appLinked;
  assert.equal(f({ routes: [R("app", "collecting")], error: "x" }), false);
  assert.equal(f({ routes: null }), false); assert.equal(f(null), false); assert.equal(f(undefined), false); assert.equal(f({}), false);
});
t("LK4 ★ 실서비스 버그 — 슬랙 OAuth 가 끝나 set_scope(«확인 필요» 묶음)가 되면 그 칸은 끝이고, 줄에 «연결 중» 을 달지 않는다", () => {
  const g = need().hubTiles(IN({ apps: [{ app: "slack", label: "슬랙", bucket: "half", word: "연결됨 — 무엇을 모을지만 정하면 돼요", linked: true }] }));
  const slack = g.apps[0];
  assert.equal(slack.linked, true, "set_scope 가 연결로 안 잡힌다");
  assert.equal(need().planItemDone(P("app:slack"), g.apps, null), true, "★ 연결이 끝났는데 차례가 안 넘어간다");
  const b = board([P("app:slack"), P("app:notion")], [], [], "app:slack");
  assert.deepEqual(need().planFaces(b.steps, g.apps), { "app:notion": "next" }, "★ 연결된 줄에 «연결 중» 이 남는다");
  assert.equal(need().rowFace(slack).act, "확인 필요", "연결됐으면 줄은 자기 상태를 말한다");
});
t("LK5 linked 를 안 주면 연결됨 묶음(on)인지로 본다", () => {
  const g = need().hubTiles(IN({ apps: APPS }));
  assert.deepEqual(g.apps.map((x) => [x.pane, x.linked]), [["google", false], ["slack", true], ["clickup", true], ["notion", false], ["linear", false], ["figma", false]]);
});

const GH = (bucket, word, linked) => ({ app: "github", label: "깃허브", bucket, word, ...(linked == null ? {} : { linked }) });
const GL = (bucket, word, linked) => ({ app: "gitlab", label: "깃랩", bucket, word, ...(linked == null ? {} : { linked }) });
t("CA1 ★ 깃허브 · 깃랩은 코드 저장소에만 선다 — 앱 상태가 있으면 그 줄이 앱 줄(세션에 맡긴다 · 상세는 그 앱), 다른 Git 서버는 처음 설정에서 등록 줄 그대로", () => {
  const g = need().hubTiles(IN({ apps: [APPS[0], GH("off", "아직 연결 전", false), GL("off", "아직 연결 전 — 개인 토큰으로 연결해요", false)], repos: [] }));
  assert.deepEqual(g.apps.map((x) => x.key), ["app:slack"], "★ 외부 앱 묶음에 깃허브 · 깃랩이 또 선다");
  assert.deepEqual(g.code.map((x) => [x.key, x.kind, x.pane, x.tone, x.linked]), [
    ["code:github", "app", "github", "off", false], ["code:gitlab", "app", "gitlab", "off", false], ["code:other", "data", "_git", "off", undefined]]);
  assert.equal(need().connectWay(g.code[0], { aiOn: 1, canDrive: true }), "session", "깃허브 줄을 세션에 못 맡긴다");
  assert.equal(need().connectWay(g.code[2], { aiOn: 1, canDrive: true }), "session", "(#5999) 다른 Git 서버도 평상시에는 세션에 맡긴다");
  assert.equal(need().connectWay(g.code[2], { aiOn: 1, canDrive: true, onboarding: true }), "detail", "처음 설정의 다른 Git 서버는 등록 줄 그대로");
  assert.equal(need().pickable(g.code[0]), true); assert.equal(need().pickable(g.code[2]), false);
});
t("CA2 깃허브 줄 — 등록된 저장소가 있으면 연결됨(아랫줄에 저장소 수) · 앱만 연결돼도 연결됨", () => {
  const a = need().hubTiles(IN({ apps: [GH("off", "아직 연결 전", false)], repos: REPOS })).code[0];
  assert.deepEqual([a.tone, a.linked, a.word], ["on", true, "저장소 1개"]);
  assert.deepEqual(need().rowFace(a), { act: "연결됨", kind: "ok", sub: "저장소 1개" });
  const b = need().hubTiles(IN({ apps: [GH("half", "연결됨 — 무엇을 모을지만 정하면 돼요", true)], repos: [] })).code[0];
  assert.deepEqual([b.tone, b.linked, need().pickable(b)], ["half", true, false]);
});
t("CA3 ★ 저장소를 못 읽어도 깃허브 · 깃랩 앱 줄은 선다 — 못 읽음 줄 하나가 뒤에", () => {
  const g = need().hubTiles(IN({ apps: [GH("off", "x", false)], repos: null }));
  assert.deepEqual(g.code.map((x) => [x.key, x.tone]), [["code:github", "off"], ["code:_", "err"]]);
});
t("CA4 주소 #/connect/github 는 코드 저장소 줄의 상세로 열린다 — 외부 앱 묶음에 없어도", () => {
  const g = need().hubTiles(IN({ apps: [APPS[0], GH("off", "x", false)] }));
  assert.equal(need().hubPane("github", g), "github"); assert.equal(need().hubPane("gitlab", g), null);
});

t("PK1 고를 수 있다 — 연결 전 · 모름 · 다시 로그인이 필요한(확인 필요 · 연결 안 끝남) 앱 줄", () => {
  for (const x of [tile({ tone: "off", linked: false }), tile({ tone: "unknown" }), tile({ tone: "half", linked: false })]) assert.equal(need().pickable(x), true, JSON.stringify(x));
});
t("PK2 ★ 고를 수 없다 — 연결됨 · 연결 끝난 확인 필요 · 준비 필요 · 못 읽음 · 누를 곳 없음 · 데이터 줄", () => {
  for (const x of [tile({ tone: "on", linked: true }), tile({ tone: "half", linked: true }), tile({ tone: "soon" }), tile({ tone: "err" }), tile({ tone: "off", pane: "" }), tile({ kind: "data", tone: "off", pane: "_git" })]) {
    assert.equal(need().pickable(x), false, JSON.stringify(x));
  }
});

const AIT = (icon, label, tone) => ({ key: "ai:" + icon, kind: "ai", icon, label, word: "", tone, pane: "_ai" });
const INL = { claude: true, codex: true };
t("ST1 자료 정리 승인 — 서버가 요구하고 · 클로드가 로그인돼 있고 · 승인이 없으면 맨 앞에 Claude", () => {
  assert.deepEqual(need().seatFor([AIT("claude", "Claude", "on"), AIT("codex", "ChatGPT", "off")], { needed: true, ok: [] }, INL), { harness: "claude", label: "Claude" });
  assert.deepEqual(need().seatFor([AIT("antigravity", "Gemini", "on"), AIT("codex", "ChatGPT", "on")], { needed: true, ok: [] }, INL), { harness: "codex", label: "ChatGPT" });
});
t("ST2 ★ 두지 않는다 — 승인이 이미 있다(어느 AI 든) · 서버가 요구하지 않는다 · 현황을 모른다", () => {
  const ai = [AIT("claude", "Claude", "on"), AIT("codex", "ChatGPT", "on")];
  assert.equal(need().seatFor(ai, { needed: true, ok: ["codex"] }, INL), null);
  assert.equal(need().seatFor(ai, { needed: false, ok: [] }, INL), null);
  assert.equal(need().seatFor(ai, null, INL), null);
});
t("ST3 ★ 로그인한 AI 가 화면에서 승인할 수 없는 것(제미나이 등)뿐이거나 로그인 안 됨이면 두지 않는다", () => {
  assert.equal(need().seatFor([AIT("antigravity", "Gemini", "on"), AIT("claude", "Claude", "off")], { needed: true, ok: [] }, INL), null);
  assert.equal(need().seatFor([], { needed: true, ok: [] }, INL), null);
});
const SEATC = { harness: "codex", label: "ChatGPT" };
const SFO = (o) => ({ plan: [], canDrive: true, tried: false, ...(o || {}) });
const sf = (seat, o) => { const f = need().seatAtFinish; assert.equal(typeof f, "function", "seatAtFinish 가 없다 — 끝내기 전에 승인이 남았는지 보는 판정이 없다"); return f(seat, SFO(o)); };
t("SF1 ★ 승인이 남았고 차례가 비었다(앱을 고르지 않고 끝낸다) → 그 AI 의 승인부터", () => {
  assert.deepEqual(sf(SEATC), SEATC);
});
t("SF2 ★ 남은 승인이 없으면(null) 그대로 끝낸다", () => {
  assert.equal(sf(null), null);
  assert.equal(sf(null, { plan: [P("app:slack")] }), null);
});
t("SF3 ★ 세션에 맡길 길이 없으면(브라우저로 연 웹) 묻지 않는다", () => {
  assert.equal(sf(SEATC, { canDrive: false }), null);
});
t("SF4 ★ 경계 — 이번 차례에 승인 칸이 정확히 하나 올라 있으면 다시 묻지 않는다", () => {
  assert.equal(sf(SEATC, { plan: [P("seat:codex", "seat", "ChatGPT", "codex")] }), null);
});
t("SF5 앱 칸만 있는 차례(줄의 [연결] 로 시작한 차례)면 승인은 아직 안 물었다 → 그 AI", () => {
  assert.deepEqual(sf(SEATC, { plan: [P("app:slack"), P("app:notion")] }), SEATC);
});
t("SF6 ★ 이 화면에서 이미 한 번 맡겼으면(세션을 못 열었어도) 다시 묻지 않는다 — 사람이 갇히지 않게", () => {
  assert.equal(sf(SEATC, { tried: true }), null);
  assert.equal(sf(SEATC, { tried: true, plan: [P("app:slack")] }), null);
});
t("SF7 승인 칸이 맨 앞이 아니어도(도는 차례 뒤에 붙였다) 올라 있으면 다시 묻지 않는다", () => {
  assert.equal(sf(SEATC, { plan: [P("app:slack"), P("seat:claude", "seat", "Claude", "claude")] }), null);
});
t("PL 차례 — 승인 칸(있으면)이 맨 앞, 그 뒤 고른 줄(고른 차례 · 겹치면 한 번)", () => {
  const picked = [tile({ key: "app:slack", label: "슬랙", icon: "slack" }), tile({ key: "code:github", label: "깃허브", icon: "github" }), tile({ key: "app:slack", label: "슬랙", icon: "slack" })];
  assert.deepEqual(need().runPlan({ harness: "claude", label: "Claude" }, picked), [
    { key: "seat:claude", kind: "seat", label: "Claude", icon: "claude" }, { key: "app:slack", kind: "app", label: "슬랙", icon: "slack" }, { key: "code:github", kind: "app", label: "깃허브", icon: "github" }]);
  assert.deepEqual(need().runPlan(null, picked.slice(0, 1)).map((x) => x.key), ["app:slack"]);
  assert.deepEqual(need().runPlan(null, []), []);
});
t("SY ★ 넣을 말 — 승인 칸은 «자료 정리 승인» 을 그대로 싣고, 앱 칸은 그 앱 연결 말", () => {
  const SEAT = "라이블리 liv-connect 스킬로 Claude 자료 정리 승인을 해 줘. 옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.";
  assert.equal(need().connectSaySeat("Claude"), SEAT);
  assert.ok(need().connectSaySeat("ChatGPT").includes("자료 정리 승인"));
  assert.equal(need().planSay({ kind: "seat", label: "Claude" }), SEAT);
  assert.equal(need().planSay({ kind: "app", label: "슬랙" }), need().connectSay("슬랙"));
});
t("SD 칸이 끝났나 — 승인: 저장됨 또는 요구 안 함 · 앱: 연결됨(linked · on) · 줄이 없으면 아직", () => {
  const seat = P("seat:claude", "seat", "Claude", "claude");
  assert.equal(need().planItemDone(seat, [], { needed: true, ok: [] }), false);
  assert.equal(need().planItemDone(seat, [], { needed: true, ok: ["claude"] }), true);
  assert.equal(need().planItemDone(seat, [], { needed: false, ok: [] }), true);
  assert.equal(need().planItemDone(seat, [], null), false);
  assert.equal(need().planItemDone(P("app:c"), TL, null), true); assert.equal(need().planItemDone(P("app:a"), TL, null), false);
  assert.equal(need().planItemDone(P("app:zzz"), TL, null), false);
});
t("RB1 처음 — 맨 앞 칸이 연결 중이고 그 칸에 말을 넣는다", () => {
  const b = board(PLAN, [], [], null);
  assert.deepEqual(b.steps.map((s) => s.state), ["doing", "wait", "wait"]);
  assert.equal(b.send.key, "seat:claude"); assert.equal(b.prev, null); assert.equal(b.finished, false); assert.deepEqual([b.doneN, b.total], [0, 3]);
});
t("RB2 ★ 한 번에 하나 — 앞 칸에 말을 넣었고 아직 안 끝났으면 다음 말을 넣지 않는다", () => {
  const b = board(PLAN, [], [], "seat:claude");
  assert.equal(b.send, null, "★ 앞 칸이 안 끝났는데 다음 말을 넣는다"); assert.equal(b.cur.key, "seat:claude");
});
t("RB3 앞 칸이 끝나면 다음 칸에 말을 넣고, 끝난 칸이 알림의 재료다", () => {
  const b = board(PLAN, ["seat:claude"], [], "seat:claude");
  assert.deepEqual(b.steps.map((s) => s.state), ["done", "doing", "wait"]);
  assert.equal(b.send.key, "app:slack"); assert.equal(b.prev.key, "seat:claude"); assert.deepEqual([b.doneN, b.total], [1, 3]);
});
t("RB4 건너뛰기 — 건너뛴 칸은 끝난 것처럼 넘어간다(얼굴은 건너뜀)", () => {
  const b = board(PLAN, ["seat:claude"], ["app:slack"], "app:slack");
  assert.deepEqual(b.steps.map((s) => s.state), ["done", "skip", "doing"]); assert.equal(b.send.key, "app:notion"); assert.equal(b.prev.key, "app:slack");
});
t("RB5 전부 끝 — 넣을 말 없음 · finished · 빈 차례는 finished 가 아니다", () => {
  const b = board(PLAN, ["seat:claude", "app:slack", "app:notion"], [], "app:notion");
  assert.deepEqual({ send: b.send, cur: b.cur, finished: b.finished, doneN: b.doneN }, { send: null, cur: null, finished: true, doneN: 3 });
  assert.equal(b.prev.key, "app:notion");
  assert.equal(board([], [], [], null).finished, false);
});
t("RB6 넘김 중 — 맨 앞이 내 차례", () => assert.deepEqual(board(PLAN, ["seat:claude"], [], "app:slack", true).steps.map((s) => s.state), ["done", "turn", "wait"]));
t("RB7 ★ 차례가 오기 전에 끝난 칸(사람이 따로 연결)은 건너가고 말을 넣지 않는다", () => {
  const b = board(PLAN, ["seat:claude", "app:slack"], [], "seat:claude");
  assert.equal(b.send.key, "app:notion"); assert.deepEqual(b.steps.map((s) => s.state), ["done", "done", "doing"]);
});
t("RN 알림 한 줄 — 승인 끝 · 연결 끝 · 건너뜀, 다음이 있으면 «다음은 …»", () => {
  assert.equal(need().runNotice({ kind: "seat", label: "Claude" }, false, { label: "슬랙" }), "Claude 승인 끝 · 다음은 슬랙");
  assert.equal(need().runNotice({ kind: "app", label: "슬랙" }, false, { label: "노션" }), "슬랙 연결 끝 · 다음은 노션");
  assert.equal(need().runNotice({ kind: "app", label: "슬랙" }, true, null), "슬랙 건너뜀");
});
t("RH 머리 한 줄", () => assert.equal(need().runHead(1, 3), "3개 중 1개 완료"));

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
