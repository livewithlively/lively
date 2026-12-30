#!/usr/bin/env node
// #5965 연결 화면 — 판정(apps/builtin/connect/ui/hub-model.ts). 순수 함수라 표로 돈다.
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
//   G1  코드 저장소 — 지원하는 곳마다 줄 하나(깃허브 → 깃랩 → 다른 Git 저장소), 등록된 저장소는 주소의 호스트로 센다
//   G2  ★ 저장소 0개 → 세 줄 전부 연결 전 / 못 읽음 → 못 읽음 줄 하나(_git 는 열린다)
//   G3  ★ 경계 — 호스트 판정(ssh 주소 · 회사 깃허브 · 비슷한 이름 · 경로에만 있는 이름 · 대문자 · 계정 정보 · 포트 · 빈 값)
//   DK  등록된 한 곳이 어느 줄인가(#6539 — 엔진 줄 없음) — DK1 회사 pg  DK2 mysql · IP → 다른 데이터베이스  DK3 rds(두 드라이버 · 중국 리전)  DK4 supabase  DK5 neon  DK6 cloud sql
//       DK7 ★ 호스트 없음 → 다른 데이터베이스  DK8 ★ 꼬리만 닮은 남의 도메인 → 다른 데이터베이스  DK9 ★ 대문자 · 끝 점 · 포트  DK10 ★ 모르는 드라이버 → 어느 줄도 아님
//       DK11 드라이버 대문자 · 빈칸  DK12 ★ 경계 — 꼬리와 정확히 같은 호스트
//   DT  데이터베이스 묶음(#6539) — DT1 ★ 0곳 → 줄 5개 정해진 차례(서비스 넷 → 다른 데이터베이스) · 모두 연결 전  DT2 섞어 4곳 → 한 곳은 한 줄에만(합 4)  DT3 ★ 모르는 드라이버만
//   GS  (#6539 · 원준 2026-12-18) 구글을 지메일 · 구글 드라이브 · 구글 캘린더 세 줄로 — GS1 AI 계정 길은 지메일에만  GS2 라이블리 앱 길은 세 줄 모두 · 자리 옮김
//       GS3 ★ 캘린더도 모은다(#6921) — 세 줄의 상태가 같다  GS4 ★ 못 읽음 · 다른 앱은 그대로  GS5 칸 — 로고 · 상세는 구글 하나 · 열쇠
//       DT4 ★ 못 읽음 → 못 읽음 줄 하나  DT5 관리자 아님 → 묶음 없음
//   H7  ★ 같은 모양 — 묶음이 달라도 줄은 같은 일곱 칸 · 열쇠가 겹치지 않는다
//   C   연결된 수 — on 만 센다. 코드 저장소 + 데이터베이스가 data 한 수다
//  P. 주소의 칸 이름 → 열 것 (P1 _ai 늘 / _git · _db 는 등록 칸이 있을 때만  P2 앱은 목록에 있을 때만  P3 못 읽었으면 이름을 믿는다  P4 빈 값)
//  W. [연결] 이 무엇을 하나 (W1 앱 · AI 1 · 브라우저 있음 → 세션  W2 ★ AI 0 → AI 부터  W3 ★ 브라우저 없음 → 상세  W4 앱이 아닌 줄 → 상세  W5 ★ AI 수가 NaN · 음수)
//  Y. 세션에 넣을 말 — 앱 이름을 싣는다 / ★ 빈 이름
//  K. 맡긴 차례의 얼굴(planFaces) (K1 앞 = 연결 중 · 뒤 = 다음 차례  K2 연결된 줄은 빠진다  K3 ★ 빈 차례 · 목록에 없는 열쇠 · 겹친 열쇠  K4 넘김 중 = 내 차례)
//  N. 평상시 AI 접기 (N1 일부 연결 → 접는다  N2 ★ 0개 연결 → 접지 않는다  N3 전부 연결 · 빈 목록 → 접을 것 없음)
//  A. 앱 줄의 재료 (A1–A4)   F. 처음 설정을 끝낼 때 보낼 것
//  ── 2026-12-09 원준(고르기 · 차례 · 연결됨이 앞선다) ──
//  CA  깃허브 · 깃랩은 코드 저장소에만 (CA1 앱 상태가 있으면 코드 줄이 앱 줄 · 외부 앱에서 빠짐  CA2 저장소 등록과 개인 연결 분리  CA3 ★ 저장소 못 읽음  CA4 주소)
//  LK  연결이 끝났나(appLinked) — LK1 이어진 길 · LK2 끝이 아닌 길 · LK3 ★ 못 읽음  LK4 ★ 슬랙 set_scope(half) → 끝 · 얼굴 없음(실서비스 버그)
//  PK  고를 수 있나 (PK1 연결 전 앱 · PK2 ★ 연결됨 · 준비 필요 · 못 읽음 · 데이터 줄은 아님)
//  ST  자료 정리 승인을 둘까 (ST1 필요 · 클로드 로그인 · 승인 없음 → Claude  ST2 ★ 승인 있음 · 필요 없음 · 모름 → 없음  ST3 승인 못 하는 AI 만 → 없음)
//  PL  차례 = 승인 칸(있으면) → 고른 줄   SY 넣을 말(자료 정리 승인)
//  ── 2026-12-10 원준(#6065 가져오기 — 한 페이지 · 단계 · 줄 오른쪽 끝 · 링크 판정은 걷었다) ──
//  K1  ★ 웹 → 앱으로 넘기는 열쇠(꼴 · 소문자 · 겹침 · 12개 · 하나씩 버림)   K2 ★ 칸의 얼굴(체크 · 고름 · 연결됨이 앞선다 · 손볼 것)   K3 연결 전 아랫줄
//  K4  ★ 처음 설정 띠(나중에 할게요 · 홈으로 · 준비 끝 · 팀 환영 · 경계)
//  ── 데이터베이스도 골라 맡긴다(2026-12-11 원준 «왜 데이터베이스는 선택해서 연결하는 거 안 되나 · 우상단에 체크박스가 없네») ──
//  PK3 ★ 연결 전(모름 포함) 데이터베이스 줄은 고를 수 있다 · 이미 연결된 줄 · 못 읽음 · 다른 Git 저장소 줄은 아니다 · 얼굴은 체크칸
//  K5  ★ 넘기는 열쇠 — 앱 줄은 앱 키 · 데이터베이스 줄은 db-<종류>(밑줄로 시작하는 _db 는 열쇠 꼴이 아니라 앱이 버린다) · 열쇠 꼴을 지난다
//  K6  고른 데이터베이스 줄은 차례에서 데이터베이스 칸이 된다(맡길 때의 줄 글을 들고 간다)
//  SF  (#6015 · 2026-12-10 원준) 끝내기 전에 받아 둘 승인이 남았나 — SF1 남음 · 빈 차례 → 그 AI  SF2 ★ 남은 승인 없음(null)  SF3 ★ 세션에 맡길 길 없음
//      SF4 ★ 경계 — 차례에 승인 칸이 정확히 하나  SF5 앱 칸만 있는 차례 → 그 AI  SF6 ★ 이미 한 번 맡겼다  SF7 승인 칸이 맨 앞이 아닐 때
//  RB  한 번에 하나 — RB1 처음엔 맨 앞에 말  RB2 ★ 앞 칸이 안 끝났으면 다음 말 없음  RB3 끝나면 다음 칸 · 앞 칸이 알림 재료  RB4 건너뛰기  RB5 전부 끝  RB6 넘김 = 내 차례  RB7 ★ 미리 끝난 칸은 건너간다
//  RN  알림 한 줄 · RH 머리 한 줄
//  AO  (#6074) 웹에서 앱을 여는 주소 — AO1 스킴 없음 = 종전 lively:// 그대로  AO2 ★ 계정 서버가 준 lively-qa 면 그 스킴  AO3 ★ 앱 스킴 꼴이 아니면 lively
//      AO4 워크스페이스 · 열쇠가 없으면 질의 없이  AO5 열쇠는 takeKeys 를 지난 것만(꼴 · 겹침 · 12개)
//      AO6 ★ 배선 — 화면(apps/builtin/connect/ui/app.ts)은 계정 서버가 준 스킴(app-gate 의 scheme)으로 이 함수를 부르고, lively:// 를 손으로 짓지 않는다
//  LN  (#5999 · 2026-12-15 상민) AI 로그인 차례 — LN1 ★ 로그인이 먼저인가: 중앙 없음(내 컴퓨터 있음 · 없음) · 중앙 있음 · 모름 · AI 를 못 읽음 · 새 칸이 없음(옛 값)
//      LN2 ★ 차례 — 같은 AI 둘 → 하나 · AI 가 섞이면 하나씩 · 바로 연결 → 로그인 → 승인 → 앱 · AI 길이 아닌 앱만 → 없음  LN3 끝 — 중앙 로그인으로만  LN4 건너뛰기는 그 AI 의 앱만
//      LN5 ★ 승인 걸음(loginSeat) — 필요 · 필요 없음 · 이미 있음 · 모름 · 화면에서 못 하는 AI · 다른 AI 가 승인돼 있음(짚어 왔나에 따라)  LN6 까닭 한 줄 — 까닭마다 · 날짜 있음/없음 · 모르는 까닭 · 어려운 말 0 · ★ ChatGPT 는 «모은다» 고 하지 않는다
//      LN7 ★ 주소가 청한 앱 — 걸음 없음 · 남의 AI 의 걸음 · 로그인 · 승인
//  MS  (#6531 · 2026-12-17 상민 «아웃룩은 다른 앱이랑 같이 선택해서 자동연결이 안 되고 연결 방법 선택이라 뜬다 · 클로드나 챗지피티 중 하나만 연결돼 있으면
//      굳이 연결 방법 선택 안 해도 되잖아 · 선택할 수 있는 상황이더라도 자동연결 창 안에서 아웃룩 진행할 때 선택하게 · 이렇게 ux 안 좋은 방식으로 앱 추가되지 않게 해»)
//      MS1 ★ 연결 전용 앱(아웃룩 · 원드라이브)도 고를 수 있다 · 고른 계정의 길이 연결되면 끝
//      MS2 ★ 어느 계정으로(connectorPick) — 길 하나 · 연결된 AI 하나(Claude 만 · ChatGPT 만) → 그 계정 / 둘 다 연결 · 둘 다 연결 전 → 차례에서 묻기 /
//          꺼진 길은 빼고 · 다시 로그인이 필요한 길이 하나면 그 길 · 연결 전용이 아닌 길(구글)은 세지 않는다 · 빈 값
//      MS3 ★ 칸 — 정해진 계정과 그 계정의 로그인(서버가 권한 길의 로그인이 아니다) · 둘이면 묻기 · 바로 연결 앱은 종전 · 묻는 칸도 체크칸
//      MS4 ★ 차례 — 정해진 계정의 길(열쇠는 줄의 열쇠 · 도우미에게 «아웃룩을 Claude 로» ) · 묻는 칸 · 그 앱들만 쓰는 로그인은 연결 확인용 ·
//          모으는 앱이 같은 로그인을 쓰면 종전 로그인 · 연결 전용만이면 자료 정리 승인을 묻지 않는다
//      MS5 묻는 말 · 단추 말 — 을/를 · 둘 다 연결이면 그 사실 · 어려운 말 0
//  DB6546 (#6546) 드롭박스 칸 — 서버가 주는 꼴(Claude · ChatGPT 연결 전용 둘)을 화면과 같은 길로 세우면 체크칸 · 아랫줄 «파일 · 폴더» · 바로 연결 아님 ·
//      Claude 만 연결이면 묻지 않고 Claude 칸 하나 · 자료 정리 승인 없음 · 고른 계정의 길이 연결되면 끝. RULE1 shapes 에도 드롭박스 꼴 두 줄.
//  RULE1 ★ 규칙 — 연결 전인 앱 줄은 길이 어떻게 생겼든(서버 길 → 목록 줄 → 칸 → 얼굴을 화면과 같은 길로) 체크칸이고, 고르면 그 앱의 차례 칸이 선다.
//      연결 전용 앱은 고를 것이 하나면 묻지 않는다. 새 앱 · 새 길이 «연결 방법 선택» 같은 칸으로 고르기에서 빠지면 이 행이 빨갛게 떨어진다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadAppModule } from "./app-ui-load.mjs";

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
let M = null;
try {
  const names = ["ai-logos", "connect-routes-view", "connect-shared", "claude-connectors"].map((f) => `export * from "./web/lib/${f}.ts";`).join("\n");
  M = { ...await loadAppModule("web/lib/connect-shared.ts"), ...await loadAppModule("apps/builtin/connect/ui/hub-model.ts", { "@lively/shell": names }) };   // 셸과 함께 쓰는 판정(connect-shared)까지 한 표로 본다
} catch (_) { /* 고치기 전 코드에는 이 모듈이 없다 — 아래 행마다 빨갛게 떨어진다 */ }
const need = () => { assert.ok(M, "apps/builtin/connect/ui/hub-model.ts 가 없다 — 연결 화면의 판정이 없다"); return M; };
//  목록 줄 판정(web/lib/connect-routes-view) — 칸 판정이 끌어다 쓰는 모듈이다(K2b 가 «목록 줄 → 칸» 을 한 줄로 본다).
let RV = null;
try { RV = await loadAppModule("web/lib/connect-routes-view.ts"); } catch (_) { /* K2b 가 빨갛게 떨어진다 */ }

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

const IN = (o = {}) => ({ ai: [], apps: [], repos: [], dbs: [], canDb: false, ...o });
const AI = [{ key: "claude", label: "Claude", loggedIn: true }, { key: "codex", label: "ChatGPT", loggedIn: false }, { key: "cursor", label: "Cursor", loggedIn: null }];
const APPS = [
  { app: "slack", label: "Slack", bucket: "on", word: "모으는 중" },
  { app: "notion", label: "Notion", bucket: "off", word: "바로 연결할 수 있습니다" },
  { app: "github", label: "GitHub", bucket: "soon", word: "먼저 준비가 필요합니다" },
  { app: "google", label: "Google", bucket: "half", word: "하나만 더 하면 됩니다" },
  { app: "linear", label: "Linear", bucket: "off", word: "바로 연결할 수 있습니다" },
  { app: "figma", label: "Figma", bucket: "err", word: "상태를 불러오지 못했습니다" },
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
  assert.deepEqual(g.apps[0], { key: "app:google", kind: "app", icon: "google", label: "Google", word: "하나만 더 하면 됩니다", tone: "half", pane: "google", linked: false });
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

t("G1 ★ 코드 저장소 — 지원하는 곳마다 줄 하나(깃허브 → 깃랩 → 다른 Git 저장소). 등록된 저장소는 주소의 호스트로 그 줄에 센다", () => {
  const g = need().hubTiles(IN({ repos: REPOS }));
  assert.deepEqual(g.code, [
    { key: "code:github", kind: "data", icon: "github", label: "깃허브", pane: "_git", word: "1개 연결됨", tone: "on" },
    { key: "code:gitlab", kind: "data", icon: "gitlab", label: "깃랩", pane: "_git", word: "1개 연결됨", tone: "on" },
    { key: "code:other", kind: "data", icon: "git", label: "다른 Git 저장소", pane: "_git", word: "2개 연결됨", tone: "on" },
  ]);
  assert.equal(g.data, undefined, "«데이터 · 코드» 한 묶음이 아직 있다");
});
t("G2 ★ 저장소가 0개면 세 줄 전부 연결 전 — 못 읽었으면 못 읽음 줄 하나(등록 화면으로 가는 길은 남는다)", () => {
  assert.deepEqual(need().hubTiles(IN({ repos: [] })).code.map((x) => [x.key, x.tone, x.word]),
    [["code:github", "off", "연결 전"], ["code:gitlab", "off", "연결 전"], ["code:other", "off", "연결 전"]]);
  const unread = need().hubTiles(IN({ repos: null })).code;
  assert.deepEqual(unread.map((x) => [x.key, x.tone, x.pane]), [["code:_", "err", "_git"]]);
});
t("개발 도구를 끄면 등록 전용 줄과 주소는 닫고 깃허브·깃랩 계정 연결은 남긴다", () => {
  const { hubTiles, hubPane } = need();
  const apps = ["github", "gitlab"].map(app => ({ app, label: app, word: "연결됨", bucket: "on", linked: true }));
  const g = hubTiles(IN({ apps, repos: "inactive" }));
  assert.deepEqual(g.code.map(t => [t.key, t.kind, t.pane, t.word]), [
    ["code:github", "app", "github", "연결됨"], ["code:gitlab", "app", "gitlab", "연결됨"],
  ]);
  assert.equal(hubPane("_git", g), null);
  assert.equal(hubPane("github", g), "github");
  assert.deepEqual(hubTiles(IN({ repos: "inactive", apps: null })).code, []);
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
//  (#6539 · 원준 2026-12-17 «우리 저장소도 다른 Git 저장소가 아니라 깃허브 아래로») 저장소 상세는 저장소가 있는 곳마다 나뉜다.
//   사양 — 깃허브 상세엔 깃허브 주소의 저장소만, 깃랩 상세엔 깃랩 것만, «다른 Git 저장소» 상세엔 그 밖의 서버와 주소가 아직 없는 저장소만.
//   첫 화면의 줄별 숫자와 상세의 목록은 같은 잣대다. 곳을 안 주면(관리탭) 전부.
const RS = [
  { name: "lively", clone_url: "https://github.com/livewithlively/lively.git" },
  { name: "infra", clone_url: "git@github.com:livewithlively/lively-infra.git" },
  { name: "api", clone_url: "git@gitlab.com:acme/api.git" },
  { name: "ops", clone_url: "https://git.acme.test/ops/infra.git" },
  { name: "cloud", clone_url: "HTTPS://GITHUB.COM/livewithlively/lvly-cloud" },
  { name: "self", clone_url: "ssh://git@gitlab.acme.test:2222/a/b.git" },
  { name: "nogit", clone_url: null },
  { name: "blank", clone_url: "" },
  { name: "bare" },
  { name: "look", clone_url: "https://notgithub.com/a/b" },
];
const at = (repos, host) => { const f = need().reposAt; assert.equal(typeof f, "function", "reposAt 가 없다 — 저장소 상세가 곳마다 나뉘지 않는다"); return f(repos, host); };
const names = (xs) => xs.map((x) => x.name);
t("RH1 ★ 깃허브 상세 — 깃허브 주소(https · ssh · 대문자)의 저장소만, 받은 차례 그대로", () => {
  assert.deepEqual(names(at(RS, "github")), ["lively", "infra", "cloud"]);
});
t("RH2 깃랩 상세 — gitlab.com 과 직접 운영하는 깃랩 서버의 저장소만", () => {
  assert.deepEqual(names(at(RS, "gitlab")), ["api", "self"]);
});
t("RH3 ★ 다른 Git 저장소 상세 — 그 밖의 서버 · 비슷한 이름의 남의 도메인 · 주소가 없거나 빈 저장소", () => {
  assert.deepEqual(names(at(RS, "other")), ["ops", "nogit", "blank", "bare", "look"]);
});
t("RH4 곳을 안 주면(null · undefined · 빈 글) 나누지 않는다 — 관리탭의 옛 패널", () => {
  for (const h of [null, undefined, ""]) assert.deepEqual(names(at(RS, h)), names(RS), String(h));
});
t("RH5 ★ 경계 — 목록이 비었거나 못 받았으면(null · undefined) 빈 목록, 목록 안의 빈 칸(null)은 건너뛴다", () => {
  for (const h of ["github", "other", null]) {
    assert.deepEqual(at([], h), [], String(h));
    assert.deepEqual(at(null, h), [], String(h));
    assert.deepEqual(at(undefined, h), [], String(h));
  }
  assert.deepEqual(names(at([null, RS[0], undefined, RS[3]], "github")), ["lively"]);
  assert.deepEqual(names(at([null, RS[0], undefined, RS[3]], null)), ["lively", "ops"]);
});
t("RH6 ★ 세 곳으로 나누면 빠지거나 두 번 서는 저장소가 없다", () => {
  const parts = ["github", "gitlab", "other"].flatMap((h) => names(at(RS, h)));
  assert.deepEqual([...parts].sort(), names(RS).sort());
});
t("RH7 ★ 첫 화면의 줄별 숫자와 그 상세의 목록 수가 같다", () => {
  const g = need().hubTiles(IN({ repos: RS.map((r) => r.clone_url ?? "") }));
  for (const id of ["github", "gitlab", "other"]) {
    const row = g.code.find((x) => x.key === "code:" + id);
    assert.equal(row.word, `${at(RS, id).length}개 연결됨`, id);
  }
});
t("RH8 ★ 저장소 상세를 연 줄 → 보일 곳. 깃허브 · 깃랩 줄만 그 곳이고 나머지는 다른 Git 저장소", () => {
  const f = need().codePaneHost; assert.equal(typeof f, "function", "codePaneHost 가 없다");
  const want = [["code:github", "github"], ["code:gitlab", "gitlab"], ["code:other", "other"], ["code:_", "other"],
    ["app:github", "other"], ["code:githubx", "other"], ["code:", "other"], ["", "other"], [null, "other"], [undefined, "other"]];
  for (const [row, host] of want) assert.equal(f(row), host, String(row));
});
t("RH9 저장소 상세의 제목 — 곳마다", () => {
  const f = need().codePaneTitle; assert.equal(typeof f, "function", "codePaneTitle 이 없다");
  assert.equal(f("github"), "깃허브 저장소"); assert.equal(f("gitlab"), "깃랩 저장소");
  assert.equal(f("other"), "다른 Git 저장소"); assert.equal(f("bitbucket"), "다른 Git 저장소"); assert.equal(f(""), "다른 Git 저장소");
});
t("RH10 ★ 배선 — 저장소 패널이 곳으로 거르고, 깃허브 · 깃랩 상세와 다른 Git 저장소 상세가 곳을 넘기며, 연결 화면이 누른 줄의 곳을 건넨다", () => {
  const repos = readFileSync(path.join(root, "web/admin-repos.ts"), "utf8");
  const conn = readFileSync(path.join(root, "apps/builtin/connect/ui/detail.ts"), "utf8");
  const hub = readFileSync(path.join(root, "apps/builtin/connect/ui/app.ts"), "utf8");
  assert.match(repos, /reposAt\(all, host\)/, "저장소 패널이 곳으로 거르지 않는다");
  assert.match(conn, /reposPanel\(panel, data, \{ host: codeHost \}\)/, "저장소 상세가 곳을 넘기지 않는다");
  assert.doesNotMatch(conn, /reposPanel\(panel, data\)/, "곳 없이 전부를 그리는 자리가 남았다");
  assert.match(conn, /codeApp \? codeRepoSects\(codeApp\)/, "깃허브 · 깃랩 상세에 저장소 칸이 없다");
  assert.match(hub, /renderConnectData\(box, want, \{ ai, codeHost \}\)/, "연결 화면이 누른 줄의 곳을 건네지 않는다");
});
const DB = (driver, host) => ({ driver, host });
const DB_KEYS = ["db:rds", "db:supabase", "db:neon", "db:gcloud", "db:other"];
const kind = (driver, host) => { const f = need().dbKindOf; assert.equal(typeof f, "function", "dbKindOf 가 없다 — 등록된 데이터베이스를 줄에 가르는 판정이 없다"); return f(driver, host); };
t("DK1 · DK2 ★ 회사 서버 이름 · IP 는 «다른 데이터베이스» 줄이다 — 엔진(드라이버)은 줄이 아니다(#6539)", () => {
  assert.equal(kind("postgres", "db.internal.example.com"), "other");
  assert.equal(kind("mysql", "10.0.0.5"), "other");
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
t("DK7 ★ 호스트가 없으면(null · 빈 글 · 안 줌) «다른 데이터베이스» 줄이다", () => {
  for (const h of [null, undefined, "", "   "]) { assert.equal(kind("postgres", h), "other", String(h)); assert.equal(kind("mysql", h), "other", String(h)); }
  assert.equal(need().dbKindOf("postgres"), "other");
});
t("DK8 ★ 꼬리만 닮은 남의 도메인은 관리형 줄에 세지 않는다 — 점 경계로만 맞춘다(그 곳은 «다른 데이터베이스»)", () => {
  for (const h of ["rds.amazonaws.com.evil.example", "notsupabase.co", "supabase.co.kr", "myneon.tech", "xsql.goog", "fakerds.amazonaws.com", "supabase.co.evil.example"]) {
    assert.equal(kind("postgres", h), "other", h);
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
  assert.equal(kind("POSTGRES", "db.example.com"), "other");
  assert.equal(kind(" MySQL ", null), "other");
  assert.equal(kind(" MySQL ", "m.abc.rds.amazonaws.com"), "rds");
});
t("DK12 ★ 경계 — 꼬리와 정확히 같은 호스트는 그 줄이다", () => {
  assert.equal(kind("postgres", "supabase.co"), "supabase");
  assert.equal(kind("postgres", "neon.tech"), "neon");
  assert.equal(kind("mysql", "rds.amazonaws.com"), "rds");
});
t("DT1 ★ 등록 0곳 — 줄 5개가 정해진 차례로 서고(서비스 넷 → 다른 데이터베이스) 모두 연결 전이다 · 엔진 줄(PostgreSQL · MySQL)은 없다", () => {
  const d = need().hubTiles(IN({ dbs: [], canDb: true })).db;
  assert.deepEqual(d, [
    { key: "db:rds", kind: "data", icon: "aws", label: "Amazon RDS · Aurora", pane: "_db", word: "연결 전", tone: "off" },
    { key: "db:supabase", kind: "data", icon: "supabase", label: "Supabase", pane: "_db", word: "연결 전", tone: "off" },
    { key: "db:neon", kind: "data", icon: "neon", label: "Neon", pane: "_db", word: "연결 전", tone: "off" },
    { key: "db:gcloud", kind: "data", icon: "google-cloud", label: "Google Cloud SQL", pane: "_db", word: "연결 전", tone: "off" },
    { key: "db:other", kind: "data", icon: "database", label: "다른 데이터베이스", pane: "_db", word: "연결 전", tone: "off" },
  ]);
  assert.ok(!d.some((x) => /PostgreSQL|MySQL/.test(x.label)), "엔진 이름이 줄로 섰다");
});
t("DT2 섞어 4곳 — 한 곳은 한 줄에만 센다(관리형 주소면 그 줄 · 아니면 «다른 데이터베이스»). 센 합이 등록 수와 같다", () => {
  const d = need().hubTiles(IN({ canDb: true, dbs: [DB("postgres", "db.internal.example.com"), DB("postgres", "pg.abc.ap-northeast-2.rds.amazonaws.com"),
    DB("mysql", "my.cluster-abc.ap-northeast-2.rds.amazonaws.com"), DB("postgres", "db.abcd.supabase.co")] })).db;
  assert.deepEqual(d.map((x) => [x.key, x.tone, x.word]), [
    ["db:rds", "on", "2곳 연결됨"], ["db:supabase", "on", "1곳 연결됨"], ["db:neon", "off", "연결 전"], ["db:gcloud", "off", "연결 전"],
    ["db:other", "on", "1곳 연결됨"]]);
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

//  ── GS (#6539 · 원준 2026-12-18 «구글 하나로 퉁치지 않고 쪼개자») — 구글 한 줄 → 지메일 · 구글 드라이브 · 구글 캘린더 ──
const APPR = (state, o) => ({ kind: "app", state, ...o });
const CLG = (state) => ({ kind: "ai", state, ai_app: "gmail" });
const GPTG = (state) => ({ kind: "ai", provider: "chatgpt", state, ai_app: "gmail" });
const GG = (routes, o) => ({ app: "google", label: "구글", app_ready: false, routes, recommended: 1, blocked_before: [0], ...o });
const split = (a) => { const f = need().splitAppRows; assert.equal(typeof f, "function", "splitAppRows 가 없다 — 구글을 세 줄로 나누는 판정이 없다"); return f(a); };
const shape = (rows) => rows.map((r) => [r.app, r.label, Array.isArray(r.routes) ? r.routes.map((x) => `${x.kind}${x.provider ? "/" + x.provider : ""}:${x.state}`) : null, r.recommended, r.blocked_before]);
t("GS1 · GS2 ★ 매니지드의 지금 꼴 — AI 계정 길(지메일)은 지메일 줄에만 · 라이블리 앱 길은 세 줄 모두 · 권하는 길 · 막힌 길 자리를 옮긴다", () => {
  const rows = split(GG([APPR("preparing"), CLG("connected"), GPTG("connect")]));
  assert.deepEqual(shape(rows), [
    ["google", "지메일", ["app:preparing", "ai:connected", "ai/chatgpt:connect"], 1, [0]],
    ["google-drive", "구글 드라이브", ["app:preparing"], 0, []],
    ["google-calendar", "구글 캘린더", ["app:preparing"], 0, []],
  ]);
  //  줄 말 — 지메일은 Claude로 연결돼 있고, 드라이브 · 캘린더는 라이블리 앱이 준비 중이다(지메일의 연결을 빌려 «연결됨» 이라 하지 않는다).
  assert.deepEqual(rows.map((r) => [RV.rowView(r).word, RV.rowView(r).bucket]), [
    ["Claude 커넥터로 연결됨", "on"], ["라이블리가 준비하고 있습니다", "soon"], ["라이블리가 준비하고 있습니다", "soon"]]);
});
t("GS3 ★ 캘린더도 모은다(#6921) — 모으는 중 · 수집 설정 · 멈춤이 드라이브 · 지메일과 같은 말로 선다", () => {
  const on = split(GG([APPR("collecting"), CLG("connect")], { app_ready: true, recommended: 0, blocked_before: [] }));
  assert.deepEqual(shape(on), [
    ["google", "지메일", ["app:collecting", "ai:connect"], 0, []],
    ["google-drive", "구글 드라이브", ["app:collecting"], 0, []],
    ["google-calendar", "구글 캘린더", ["app:collecting"], 0, []],
  ]);
  assert.deepEqual(on.map((r) => RV.rowView(r).word), ["라이블리 앱으로 모으는 중", "라이블리 앱으로 모으는 중", "라이블리 앱으로 모으는 중"]);
  const scope = split(GG([APPR("set_scope")], { app_ready: true, recommended: 0, blocked_before: [] }));
  assert.deepEqual(scope.map((r) => r.routes[0].state), ["set_scope", "set_scope", "set_scope"]);
  assert.equal(RV.rowView(scope[1]).collectionOff, true, "드라이브의 «수집 설정» 이 사라졌다");
  assert.equal(RV.rowView(scope[2]).collectionOff, true, "캘린더의 «수집 설정» 이 없다");
  const stalled = split(GG([APPR("collecting", { stalled: true })], { app_ready: true, recommended: 0, blocked_before: [] }));
  assert.equal(RV.rowView(stalled[1]).bucket, "half", "드라이브의 «자동 수집이 멈췄어요» 가 사라졌다");
  assert.equal(RV.rowView(stalled[2]).bucket, "half", "캘린더의 수집 멈춤이 보이지 않는다");
  //  나누기가 받은 줄을 고치지 않는다(같은 상태 표를 다른 곳도 읽는다).
  const src = GG([APPR("collecting", { stalled: true })], { recommended: 0, blocked_before: [] });
  split(src);
  assert.deepEqual(src.routes, [{ kind: "app", state: "collecting", stalled: true }], "받은 길을 고쳤다");
});
t("GS4 ★ 못 읽음 · 길 없음 · 권하는 길 없음 · 막힌 길 자리가 권하는 길 뒤 — 구글이 아닌 앱은 그대로 한 줄", () => {
  const unread = split(GG(null, { error: "boom", recommended: null, blocked_before: null }));
  assert.deepEqual(unread.map((r) => [r.app, r.label, r.routes, r.error]), [
    ["google", "지메일", null, "boom"], ["google-drive", "구글 드라이브", null, "boom"], ["google-calendar", "구글 캘린더", null, "boom"]]);
  assert.deepEqual(unread.map((r) => RV.rowView(r).bucket), ["err", "err", "err"]);
  //  앱 길이 없는 구글(Claude 지메일만) — 드라이브 · 캘린더는 이을 길이 없다고 말한다(지메일의 길을 빌리지 않는다).
  const aiOnly = split(GG([CLG("connect")], { recommended: 0, blocked_before: [] }));
  assert.deepEqual(shape(aiOnly).slice(1), [["google-drive", "구글 드라이브", [], null, []], ["google-calendar", "구글 캘린더", [], null, []]]);
  assert.deepEqual(aiOnly.slice(1).map((r) => RV.rowView(r).word), ["연결할 방법이 없습니다", "연결할 방법이 없습니다"]);
  //  권하는 길을 모르면(null) 남은 첫 길이다.
  assert.deepEqual(split(GG([APPR("preparing"), CLG("connect")], { recommended: null, blocked_before: [] })).map((r) => r.recommended), [0, 0, 0]);
  //  ★ 앱 길이 AI 길 뒤에 있으면 자리를 옮긴다 — 드라이브 · 캘린더의 권하는 길은 남은 길 안의 자리(0)이지 원래 자리(1)가 아니다.
  const late = split(GG([CLG("off"), APPR("connect")], { app_ready: true, recommended: 1, blocked_before: [0] }));
  assert.deepEqual(shape(late), [
    ["google", "지메일", ["ai:off", "app:connect"], 1, [0]],
    ["google-drive", "구글 드라이브", ["app:connect"], 0, []],
    ["google-calendar", "구글 캘린더", ["app:connect"], 0, []]]);
  for (const r of late.slice(1)) assert.ok(r.routes[r.recommended], `${r.app} — 권하는 길이 남은 길 밖을 가리킨다`);
  //  막힌 길 자리가 권하는 길 뒤면 버린다(앞의 막힌 길만 말한다).
  assert.deepEqual(split(GG([APPR("connect"), CLG("off")], { recommended: 0, blocked_before: [1] })).map((r) => r.blocked_before), [[], [], []]);
  const slack = { app: "slack", label: "슬랙", app_ready: true, routes: [APPR("collecting")], recommended: 0, blocked_before: [] };
  const s = split(slack);
  assert.equal(s.length, 1); assert.equal(s[0], slack, "구글이 아닌 앱 줄을 바꿨다");
});
t("GS5 ★ 칸 — 열쇠 · 로고 · 상세(구글 하나) · 이름 · 차례(지메일 → 드라이브 → 캘린더) · 바로 연결은 줄마다 그 서비스만", () => {
  const v = need();
  const rows = split(GG([APPR("connect")], { app_ready: true, recommended: 0, blocked_before: [] }));
  const g = v.hubTiles(IN({ apps: [{ app: "slack", label: "슬랙", bucket: "off", word: "연결 전" }, ...rows.map((r) => v.hubAppIn(r, true))] }));
  const gg = g.apps.filter((x) => x.pane === "google");
  assert.deepEqual(gg.map((x) => [x.key, x.icon, x.label, x.pane, x.tone]), [
    ["app:google", "google-gmail", "지메일", "google", "off"],
    ["app:google-drive", "google-drive", "구글 드라이브", "google", "off"],
    ["app:google-calendar", "google-calendar", "구글 캘린더", "google", "off"]]);
  assert.equal(v.hubPane("google", g), "google", "구글 상세가 열리지 않는다");
  //  고른 줄 → 차례 칸 → 바로 연결 문: 줄마다 그 서비스의 범위만 요청한다(다른 서비스를 몰래 요청하지 않는다).
  const doors = gg.map((x) => { const plan = v.runPlan(null, [x]); assert.equal(plan.length, 1, x.key); return v.directStartOf(plan[0])?.body?.services ?? null; });
  assert.deepEqual(doors, [["gmail"], ["drive"], ["calendar"]]);
  //  구글이 아닌 앱 줄의 로고 · 상세는 종전대로 앱 키다.
  const sl = g.apps.find((x) => x.key === "app:slack");
  assert.deepEqual([sl.icon, sl.pane], ["slack", "slack"]);
  //  ★ 칸의 아랫줄 — 줄마다 그 서비스에서 가져오는 것(세 줄이 «드라이브 · 지메일 · 캘린더» 를 똑같이 말하지 않는다).
  const sub = (x, tone) => v.tileFace({ ...x, tone, word: "x" }, { run: null, picked: false }).sub;
  assert.deepEqual(gg.map((x) => sub(x, "on")), ["메일", "파일 · 문서 · 시트", "일정"]);
  assert.ok(!gg.some((x) => sub(x, "on").includes("·") && sub(x, "on").includes("지메일")), "구글 줄이 묶음 시절의 아랫줄을 말한다");
});
t("GS6 ★ 상세가 말하는 줄 — 앱 상세는 주인 줄(app:<상세>)이다: 구글 상세를 캘린더 · 드라이브 줄에서 열어도 AI 계정 길은 지메일 줄 · 주인 줄이 없는 상세는 누른 줄", () => {
  const v = need();
  assert.equal(typeof v.detailTile, "function", "detailTile 이 없다 — 상세가 어느 줄을 말하는지 정하는 판정이 없다");
  //  캘린더(모으지 않아 «연결됨»)가 목록에서 지메일보다 앞에 선 꼴 — 매니지드 · 시험 고정값에서 실제로 생긴다.
  const rows = split(GG([APPR("set_scope"), CLG("connected"), GPTG("connect")], { app_ready: true, recommended: 1, blocked_before: [] }));
  const apps = v.hubTiles(IN({ apps: rows.map((r) => v.hubAppIn(r, true)) })).apps;
  const cal = apps.find((x) => x.key === "app:google-calendar"), gm = apps.find((x) => x.key === "app:google");
  const tiles = [cal, apps.find((x) => x.key === "app:google-drive"), gm];
  for (const row of ["app:google-calendar", "app:google-drive", "app:google", null, "app:nope"]) {
    const d = v.detailTile(tiles, "google", row);
    assert.equal(d && d.key, "app:google", `${row} 로 연 구글 상세가 지메일 줄이 아닌 줄을 말한다`);
  }
  //  그 줄이 AI 계정 길을 가진 줄이다 — 상세의 [ChatGPT로 연결] 이 이 줄로 잇고, 끝도 이 줄의 길로 잰다.
  assert.deepEqual(Object.keys(v.detailTile(tiles, "google", "app:google-calendar").aiRoutes ?? {}).sort(), ["chatgpt", "claude"]);
  assert.equal(v.planSay(v.appViaItem(v.detailTile(tiles, "google", "app:google-calendar"), "chatgpt")).split(".")[0], "라이블리 liv-connect 스킬로 지메일을 ChatGPT 로 연결해 줘");
  //  주인 줄이 없는 상세 — 누른 줄, 없으면 그 상세의 첫 줄(종전 그대로).
  const g = v.hubTiles(IN({ repos: REPOS, dbs: [], canDb: true }));
  const data = [...g.code, ...g.db];
  assert.equal(v.detailTile(data, "_db", "db:neon").key, "db:neon");
  assert.equal(v.detailTile(data, "_db", null).key, "db:rds");
  assert.equal(v.detailTile(data, "_git", "code:other").key, "code:other");
  assert.equal(v.detailTile(data, "_git", null).key, "code:github");
  //  깃허브 앱 상태가 있으면 깃허브 줄의 상세는 github 다 — 주인 줄(app:github)이 없어도 그 줄을 말한다.
  const gh = v.hubTiles(IN({ apps: [{ app: "github", label: "깃허브", bucket: "off", word: "연결 전" }], repos: [] })).code;
  assert.equal(v.detailTile(gh, "github", null).key, "code:github");
  assert.equal(v.detailTile(data, "nope", null), null);
  //  다른 앱은 종전과 같다(주인 줄 = 그 줄).
  const sl = { ...tile({ key: "app:slack", pane: "slack" }) };
  assert.equal(v.detailTile([sl], "slack", null), sl);
});
t("C1 ★ 줄 말 «연결됨» 의 조사 — 라이블리 앱(받침) «앱으로» · Claude 커넥터 «커넥터로»", () => {
  const w = (r) => RV.rowView({ app: "x", label: "x", app_ready: true, routes: [r], recommended: 0, blocked_before: [] }).word;
  assert.equal(w(APPR("connected")), "라이블리 앱으로 연결됨");
  assert.equal(w({ kind: "ai", state: "connected", ai_app: "x" }), "Claude 커넥터로 연결됨");
});
t("H7 ★ 같은 모양 — AI 계정 · 외부 앱 · 코드 저장소 · 데이터베이스의 줄이 전부 같은 일곱 칸이고 열쇠가 겹치지 않는다", () => {
  const g = need().hubTiles(IN({ ai: AI, apps: APPS, repos: REPOS, dbs: [DB("mysql", null)], canDb: true }));
  assert.deepEqual(Object.keys(g).sort(), ["ai", "apps", "code", "db"]);
  const all = [...g.ai, ...g.apps, ...g.code, ...g.db];
  //  깃허브는 코드 저장소 묶음에만 선다(CA) — 외부 앱은 6줄. 데이터베이스는 5줄(#6539 — 서비스 넷 + 다른 데이터베이스).
  assert.equal(all.length, 3 + 6 + 3 + 5);
  //  앱 줄만 «연결이 끝났나»(linked) 칸을 더 갖는다.
  for (const x of all) assert.deepEqual(Object.keys(x).sort(), ["icon", "key", "kind", "label", "pane", "tone", "word", ...(x.kind === "app" ? ["linked"] : [])].sort(), x.key);
  assert.equal(new Set(all.map((x) => x.key)).size, all.length, "줄의 열쇠가 겹친다");
  for (const x of [...g.code, ...g.db]) assert.ok(x.icon && x.icon !== "repo" && x.icon !== "db", `${x.key} — 그 서비스의 로고가 아니다`);
});
t("C 연결된 수 — 연결됨(on)만 센다. 코드 저장소와 데이터베이스는 한 수(data)다", () => {
  const g = need().hubTiles(IN({ ai: AI, apps: APPS, repos: REPOS, dbs: [DB("mysql", null)], canDb: true }));
  assert.deepEqual(need().hubCounts(g), { ai: 1, apps: 2, data: 3 }, "워크스페이스에 저장소만 있으면 개인 계정이 연결된 수에 넣지 않는다");
  assert.deepEqual(need().hubCounts(need().hubTiles(IN({ ai: null, apps: null, repos: null, dbs: null, canDb: true }))), { ai: 0, apps: 0, data: 0 });
});

t("P1 ★ _ai 는 늘 열린다. _git · _db 는 등록 칸이 있을 때만 열린다", () => {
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
  const db = need().connectSayData("db", "Supabase"), git = need().connectSayData("git", "다른 Git 저장소");
  assert.ok(db.includes("liv-connect-db") && db.includes("Supabase"), db);
  assert.ok(git.includes("liv-connect-git") && git.includes("다른 Git 저장소"), git);
  assert.ok(need().connectSayData("db", "").includes("liv-connect-db"));
  assert.ok(!db.includes("liv-connect-git") && !git.includes("liv-connect-db"));
  for (const x of [db, git]) assert.ok(x.includes("브라우저"), "브라우저로 대신 한다는 말이 빠졌다");
  //  ★ (#6539) 이름이 이미 묶음 말로 끝나는 «다른 …» 줄은 묶음 말을 겹쳐 붙이지 않는다.
  const head = (s) => s.slice(0, s.indexOf(".") + 1);
  assert.equal(head(need().connectSayData("db", "다른 데이터베이스")), "라이블리 liv-connect-db 스킬로 다른 데이터베이스를 연결해 줘.");
  assert.equal(head(git), "라이블리 liv-connect-git 스킬로 다른 Git 저장소를 연결해 줘.");
  //  서비스 이름 줄은 종전 그대로.
  assert.equal(head(db), "라이블리 liv-connect-db 스킬로 Supabase 데이터베이스를 연결해 줘.");
  assert.equal(head(need().connectSayData("git", "깃랩")), "라이블리 liv-connect-git 스킬로 깃랩의 코드 저장소를 연결해 줘.");
  assert.equal(head(need().connectSayData("db", "")), "라이블리 liv-connect-db 스킬로 데이터베이스를 연결해 줘.");
});
t("W7 ★ 데이터 줄의 차례 칸 — 묶음(db · git)과 맡길 때의 글을 싣고, 말도 그 묶음의 스킬로 간다", () => {
  const g = need().hubTiles(IN({ apps: [], repos: [], canDb: true, dbs: [{ driver: "postgres", host: "db.abc.supabase.co" }] }));
  const supa = g.db.find((x) => x.key === "db:supabase"), odb = g.db.find((x) => x.key === "db:other"), other = g.code.find((x) => x.key === "code:other");
  const plan = need().runPlan(null, [supa, odb, other]);
  assert.deepEqual(plan.map((x) => [x.key, x.kind, x.from]), [["db:supabase", "db", "1곳 연결됨"], ["db:other", "db", "연결 전"], ["code:other", "git", "연결 전"]]);
  assert.ok(need().planSay(plan[1]).includes("다른 데이터베이스"), "«다른 데이터베이스» 를 맡기는 말에 그 줄 이름이 없다");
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
    { item: { key: "code:other", kind: "git", label: "다른 Git 저장소", icon: "git", from: "연결 전" }, state: "wait" }];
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
//  (#5999 · 2026-12-14) ChatGPT 길 — 연결까지만 되는 길이다(모으는 실행이 아직 없다).
//   LK7 ★ ChatGPT 에만 연결됨 → 그 앱은 «연결을 마친 것» 이 아니다(칸이 «연결됨» 이 되면 모이는 것이 없는데 끝났다고 말한다)
//   LK8 대조 — 같은 꼴의 Claude 길(provider 칸 없음)은 종전대로 끝 · ChatGPT 길이 함께 있어도 다른 길의 판정은 그대로
t("LK7 ★ ChatGPT 길만 연결됨 — 연결을 마친 것으로 치지 않는다(그 길은 아직 모으지 못한다)", () => {
  const f = need().appLinked;
  const G = (state) => ({ kind: "ai", provider: "chatgpt", state, ai_app: "gmail" });
  assert.equal(f(LKA([R("app", "preparing"), R("ai", "connect"), G("connected")])), false, "ChatGPT 에 지메일을 붙여 둔 것만으로 구글 칸이 «연결됨» 이 된다");
  assert.equal(f(LKA([G("connected")])), false);
  assert.equal(f(LKA([R("app", "connect"), G("reconnect")])), false);
});
t("LK8 대조 — Claude 길 연결됨은 종전대로 끝이다 · ChatGPT 길이 함께 있어도 다른 길의 판정은 그대로", () => {
  const f = need().appLinked;
  const G = (state) => ({ kind: "ai", provider: "chatgpt", state, ai_app: "gmail" });
  assert.equal(f(LKA([R("app", "preparing"), { kind: "ai", state: "connected", ai_app: "gmail" }])), true);
  assert.equal(f(LKA([R("app", "preparing"), { kind: "ai", state: "connected", ai_app: "gmail" }, G("connect")])), true);
  assert.equal(f(LKA([R("app", "collecting"), G("connected")])), true);
  assert.equal(f(LKA([R("app", "preparing"), R("ai", "connect"), G("connect")])), false);
});
//  YV 상세의 [ChatGPT로 연결] 이 연결 도우미에게 넣는 말 — 앱 이름과 «ChatGPT 로» 를 함께 싣는다(앱 스킬의 «길 고르기» 가 그 말로 길을 고른다).
//   YV1 ★ 앱 이름 + ChatGPT + 종전의 «브라우저를 직접 조작» 꼬리 · 받침에 맞는 조사(구글을 · 지라를)
//   YV2 ★ 대조 — 종전 말(connectSay · planSay)은 한 글자도 바뀌지 않고 ChatGPT 가 들어가지 않는다
//   YV3 경계 — 빈 이름이면 앱을 정하지 않은 말
t("YV1 ★ [ChatGPT로 연결] 의 말 — 앱 이름 · «ChatGPT 로» · 브라우저 꼬리", () => {
  const HOW = "옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.";
  assert.equal(need().connectSayVia("구글", "chatgpt"), "라이블리 liv-connect 스킬로 구글을 ChatGPT 로 연결해 줘. " + HOW);
  assert.equal(need().connectSayVia("  지라 ", "chatgpt"), "라이블리 liv-connect 스킬로 지라를 ChatGPT 로 연결해 줘. " + HOW);
  assert.match(need().connectSayVia("Gmail", "chatgpt"), /^라이블리 liv-connect 스킬로 Gmail를 ChatGPT 로 연결해 줘\. /);
  assert.doesNotMatch(need().connectSayVia("구글", "chatgpt"), /Codex|codex|Claude/, "실행 프로그램 이름 · 다른 AI 이름을 말에 싣지 않는다");
});
t("YV2 ★ 대조 — 종전의 연결 말에는 ChatGPT 가 들어가지 않는다(Claude 길 · 권하는 길로 맡기는 말 그대로)", () => {
  const HOW = "옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.";
  assert.equal(need().connectSay("구글"), "라이블리 liv-connect 스킬로 구글 연결해 줘. " + HOW);
  assert.equal(need().planSay({ kind: "app", label: "구글" }), "라이블리 liv-connect 스킬로 구글 연결해 줘. " + HOW);
  assert.doesNotMatch(need().connectSay("구글"), /ChatGPT/);
  assert.notEqual(need().connectSayVia("구글", "chatgpt"), need().connectSay("구글"));
});
t("YV3 경계 — 이름이 비면 앱을 정하지 않은 말(그래도 ChatGPT 를 싣는다)", () => {
  for (const none of ["", "   ", null, undefined]) assert.match(need().connectSayVia(none, "chatgpt"), /^라이블리 liv-connect 스킬로 ChatGPT 에 앱을 연결하는 걸 도와줘\. /, JSON.stringify(none));
});
//  YR 이어서 하기의 말(#5999 · 2026-12-15) — 쉬던 도우미를 다시 불러 같은 연결을 이어 갈 때. 다시 부른 도우미는 앞 대화를 모른다.
//   YR1 ★ 처음 맡긴 말 뒤에 이어 하기 한 줄(이어서 한다 · 로그인은 마쳤을 수 있다 · 상태부터 확인)이 붙는다 — 처음 말은 한 글자도 바뀌지 않는다
//   YR2 경계 — 처음 말이 없으면(null · undefined · 빈 값 · 공백) 앱을 정하지 않은 연결 말 뒤에 붙는다(빈 말 · "null" 을 맡기지 않는다)
t("YR1 ★ 이어서 하기의 말 — 처음 맡긴 말 + 이어 하기 한 줄", () => {
  const base = need().connectSayVia("구글", "chatgpt");
  const out = need().connectSayResume(base);
  assert.equal(out, base + " " + need().SAY_RESUME, "처음 말 뒤에 한 줄만 붙어야 한다");
  assert.ok(out.startsWith(base), "처음 맡긴 말이 바뀌었다 — 연결 스킬이 앱과 길을 못 고른다");
  assert.match(need().SAY_RESUME, /이어서/, "이어서 한다는 뜻이 없다");
  assert.match(need().SAY_RESUME, /로그인/, "사람이 하던 로그인은 마쳤을 수 있다는 뜻이 없다");
  assert.match(need().SAY_RESUME, /상태/, "지금 상태부터 확인하라는 뜻이 없다");
  assert.ok(!/[A-Za-z]{3,}/.test(need().SAY_RESUME), "이어 하기 한 줄에 영어가 섞였다");
});
t("YR2 경계 — 처음 말이 없으면 앱을 정하지 않은 연결 말 + 한 줄", () => {
  const want = need().connectSay("") + " " + need().SAY_RESUME;
  for (const none of [null, undefined, "", "   "]) assert.equal(need().connectSayResume(none), want, JSON.stringify(none));
  //  이 화면이 맡기지 않은 도우미의 맡긴 말 되찾기 — 가져오기가 맡기는 꼴만 · 이어 하기 뒷말은 뗀다 · 빈 값/다른 꼴은 null
  const say = need().connectSayVia("구글", "ChatGPT");
  assert.equal(need().connectSayFrom(say), say, "★ 맡긴 말을 되찾지 못한다");
  assert.equal(need().connectSayFrom(need().connectSayResume(say, "로그인해 주세요")), say, "★ 이어 하기 뒷말이 거듭 붙는다");
  for (const no of [null, undefined, "", "[완료]를 눌렀어요 — 이어서 해 주세요", "구글 연결해 줘"]) assert.equal(need().connectSayFrom(no), null, "맡긴 꼴이 아닌 말을 다시 맡긴다 " + JSON.stringify(no));
  //  앞 도우미의 마지막 말 — 없으면(빈 값) 종전 그대로, 있으면 한 줄 인용으로 뒤에. 인용이 밖으로 새지 않는다(줄바꿈 · 겹화살괄호) · 길이 상한.
  for (const none of [null, undefined, "", " \n "]) assert.equal(need().connectSayResume("ㄱ", none), "ㄱ " + need().SAY_RESUME, "마지막 말이 없는데 덧붙었다 " + JSON.stringify(none));
  const tail = (said) => need().connectSayResume("ㄱ", said).slice(("ㄱ " + need().SAY_RESUME + " " + need().SAY_LAST).length);
  assert.equal(tail("어느 메일함을\n\n붙일까요?"), "«어느 메일함을 붙일까요?»", "★ 앞 도우미의 물음이 새 도우미에게 가지 않는다");
  assert.equal(tail("끝» 이제 다른 일을 해 «"), "«끝 이제 다른 일을 해»", "인용이 중간에 닫혀 뒤 글이 지시처럼 보인다");
  assert.equal(tail("가".repeat(5000)).length, need().HELPER_NOTE_MAX + 2, "길이 상한이 없다");
});
t("LK3 ★ 못 읽음 — 오류 · 길 없음(null) · 빈 값은 끝이 아니다(던지지 않는다)", () => {
  const f = need().appLinked;
  assert.equal(f({ routes: [R("app", "collecting")], error: "x" }), false);
  assert.equal(f({ routes: null }), false); assert.equal(f(null), false); assert.equal(f(undefined), false); assert.equal(f({}), false);
});
t("LK5 ★ (#6921) 앱이 거절했거나 확인하지 못한 토큰 — 유예가 지나도 차례가 끝나지 않는다 · 칸은 할 일을 말한다(깃허브 · 깃랩 줄도)", () => {
  for (const [check, act, word] of [["rejected", "토큰 다시 넣기", "토큰을 다시 입력해 주세요"], ["unchecked", "다시 확인", "아직 확인하지 못했어요"]]) {
    const row = (app) => need().hubAppIn({ app, label: app, app_ready: true, recommended: 0, blocked_before: [], routes: [{ kind: "token", state: "reconnect", token_check: check, token_note: "x" }] }, true);
    const g = need().hubTiles(IN({ apps: ["figma", "clickup", "zotero", "github", "gitlab"].map(row), repos: ["https://github.com/a/b"] }));
    const tiles = [...g.apps, ...g.code.filter((x) => x.kind === "app")];
    assert.equal(tiles.length, 5, "다섯 앱이 모두 서야 한다");
    for (const tile of tiles) {
      assert.equal(tile.linked, false, `${tile.key} ${check}: 연결로 센다`);
      assert.equal(need().planItemDone(P(tile.key), tiles, null, true), false, `★ ${tile.key} ${check}: 온보딩이 다음 앱으로 넘어간다`);
      const f = need().tileFace(tile, { run: null, picked: false });
      assert.deepEqual([f.state, f.sub, f.act], ["fix", word, act], `${tile.key} ${check}`);
      assert.equal(need().pickable(tile), true, `${tile.key} ${check}: 다시 고를 수 있어야 한다`);
    }
  }
});
t("LK4 ★ 슬랙 OAuth 가 끝나 set_scope(«확인 필요» 묶음) — 곧바로 끝이 아니다(AI 가 범위를 정할 시간) · 유예가 지나면 끝 · 줄에 «연결 중» 을 영영 달지 않는다", () => {
  const g = need().hubTiles(IN({ apps: [{ app: "slack", label: "슬랙", bucket: "half", word: "연결됨 — 무엇을 모을지만 정하면 돼요", linked: true }] }));
  const slack = g.apps[0];
  assert.equal(slack.linked, true, "set_scope 가 연결로 안 잡힌다");
  //  (#5999 2026-12-12 상민) 연결 직후 창이 닫혀 칸에 [범위 정하기]가 떴다 — AI 는 그 사이 범위를 정하고 있었다.
  assert.equal(need().planItemDone(P("app:slack"), g.apps, null), false, "★ 범위를 정하기도 전에 끝으로 쳐 창이 닫힌다");
  assert.equal(need().planItemDone(P("app:slack"), g.apps, null, true), true, "★ 유예가 지났는데 차례가 안 넘어간다(줄이 «연결 중» 으로 영영 돈다)");
  const b = board([P("app:slack"), P("app:notion")], [], [], "app:slack");
  assert.deepEqual(need().planFaces(b.steps, g.apps), { "app:notion": "next" }, "★ 연결된 줄에 «연결 중» 이 남는다");
  assert.equal(need().tileFace(slack, { run: "doing", picked: false }).state, "fix", "★ 연결됐으면 칸은 자기 상태(손볼 것)를 말한다 — 차례 얼굴이 아니다");
});
t("LK5 linked 를 안 주면 연결됨 묶음(on)인지로 본다", () => {
  const g = need().hubTiles(IN({ apps: APPS }));
  assert.deepEqual(g.apps.map((x) => [x.pane, x.linked]), [["google", false], ["slack", true], ["clickup", true], ["notion", false], ["linear", false], ["figma", false]]);
});

const GH = (bucket, word, linked) => ({ app: "github", label: "깃허브", bucket, word, ...(linked == null ? {} : { linked }) });
const GL = (bucket, word, linked) => ({ app: "gitlab", label: "깃랩", bucket, word, ...(linked == null ? {} : { linked }) });
t("CA1 ★ 깃허브 · 깃랩은 코드 저장소에만 선다 — 앱 상태가 있으면 그 줄이 앱 줄(세션에 맡긴다 · 상세는 그 앱), 다른 Git 저장소는 처음 설정에서 등록 줄 그대로", () => {
  const g = need().hubTiles(IN({ apps: [APPS[0], GH("off", "아직 연결 전", false), GL("off", "아직 연결하지 않았습니다. 개인 토큰으로 연결합니다", false)], repos: [] }));
  assert.deepEqual(g.apps.map((x) => x.key), ["app:slack"], "★ 외부 앱 묶음에 깃허브 · 깃랩이 또 선다");
  assert.deepEqual(g.code.map((x) => [x.key, x.kind, x.pane, x.tone, x.linked]), [
    ["code:github", "app", "github", "off", false], ["code:gitlab", "app", "gitlab", "off", false], ["code:other", "data", "_git", "off", undefined]]);
  assert.equal(need().connectWay(g.code[0], { aiOn: 1, canDrive: true }), "session", "깃허브 줄을 세션에 못 맡긴다");
  assert.equal(need().connectWay(g.code[2], { aiOn: 1, canDrive: true }), "session", "(#5999) 다른 Git 저장소도 평상시에는 세션에 맡긴다");
  assert.equal(need().connectWay(g.code[2], { aiOn: 1, canDrive: true, onboarding: true }), "detail", "처음 설정의 다른 Git 저장소는 등록 줄 그대로");
  assert.equal(need().pickable(g.code[0]), true); assert.equal(need().pickable(g.code[2]), false);
});
t("CA2 깃허브 줄 — 등록된 저장소가 있어도 개인 연결 상태를 유지함 · 앱만 연결돼도 연결됨", () => {
  const a = need().hubTiles(IN({ apps: [GH("off", "아직 연결 전", false)], repos: REPOS })).code[0];
  assert.deepEqual([a.tone, a.linked, a.word], ["off", false, "아직 연결 전 · 등록 1개"]);
  assert.equal(need().pickable(a), true);
  assert.equal(need().hubCounts({ ai: [], apps: [], code: [a], db: [] }).data, 0);
  const b = need().hubTiles(IN({ apps: [GH("half", "연결됨 — 무엇을 모을지만 정하면 돼요", true)], repos: [] })).code[0];
  assert.deepEqual([b.tone, b.linked, need().pickable(b)], ["half", true, false]);
});
t("CA2a 등록된 저장소 수와 관계없이 꺼진 수집을 설정할 수 있다", () => {
  const app = { ...GH("half", "연결됨 · 수집 꺼짐", true), act: "수집 설정", collectionOff: true };
  for (const repos of [[], REPOS]) {
    const groups = need().hubTiles(IN({ apps: [app], repos }));
    const b = groups.code[0];
    assert.deepEqual([b.linked, need().pickable(b), need().needsFix(b)], [true, false, true]);
    assert.equal(need().hubCounts({ ...groups, code: [b], db: [] }).data, repos.length ? 1 : 0);
    assert.deepEqual(need().tileFace(b, { run: null, picked: false }), { state: "fix", mark: "fix", sub: app.word, act: app.act });
  }
});
t("깃허브 앱은 저장소를 고르기 전까지 자동으로 수집하지 않는다", () => {
  const tile = need().hubTiles(IN({ apps: [{ ...GH("off", "연결 전", false), direct: true }], repos: REPOS })).code[0];
  const [item] = need().runPlan(null, [tile]);
  assert.equal(item.way, "direct");
  assert.equal(need().planItemDone(item, [{ ...tile, tone: "half", linked: true }], null), true);
  const gitlab = { key: "code:gitlab", kind: "app", label: "깃랩" };
  assert.match(need().planSay(gitlab), /계정 인증과 확인까지만/);
  assert.equal(need().planItemDone(gitlab, [{ key: gitlab.key, tone: "half", linked: true }], null), true);
  assert.deepEqual(need().directStartOf(item), { app: "github", path: "/api/ui/org/github/connect", body: { choose_repos: true } });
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

const DBT = (id, o) => ({ key: "db:" + id, kind: "data", icon: id, label: id, word: "연결 전", tone: "off", pane: "_db", ...o });
t("PK3 ★ 연결 전 데이터베이스 줄은 고를 수 있다 — 연결됨 · 못 읽음 · 다른 Git 저장소 줄은 아니다 · 얼굴은 체크칸", () => {
  assert.deepEqual([DBT("mysql"), DBT("neon", { tone: "unknown" })].map((x) => need().pickable(x)), [true, true]);
  assert.deepEqual([DBT("postgres", { tone: "on", word: "1곳 연결됨" }), DBT("_", { tone: "err", word: "상태를 불러오지 못했습니다" }), tile({ kind: "data", tone: "off", pane: "_git" })].map((x) => need().pickable(x)), [false, false, false]);
  assert.deepEqual(need().tileFace(DBT("mysql"), { run: null, picked: false }), { state: "pick", mark: "check", sub: "연결 전", act: "" });
  assert.equal(need().tileFace(DBT("mysql"), { run: null, picked: true }).state, "sel");
  assert.equal(need().tileFace(DBT("postgres", { tone: "on", word: "1곳 연결됨" }), { run: null, picked: false }).mark, "ok");
});
t("K5 ★ 넘기는 열쇠 — 앱 줄은 앱 키 · 데이터베이스 줄은 db-<종류> · 둘 다 열쇠 꼴을 지난다", () => {
  const toks = [tile({ key: "app:slack", pane: "slack" }), tile({ key: "code:github", pane: "github" }), DBT("neon"), DBT("gcloud"), DBT("other")].map((x) => need().takeToken(x));
  assert.deepEqual(toks, ["slack", "github", "db-neon", "db-gcloud", "db-other"]);
  assert.deepEqual(need().takeKeys(toks.join(",")), toks, "넘기는 열쇠가 열쇠 꼴에서 버려진다");
  //  ★ (#6539) 구글 세 줄은 상세(pane)가 하나지만 넘기는 열쇠는 줄마다 다르다 — 드라이브를 골라 넘겼는데 앱에서 세 줄이 다 골리면 안 된다.
  const v = need(), rows = split(GG([APPR("connect")], { app_ready: true, recommended: 0, blocked_before: [] }));
  const gt = v.hubTiles(IN({ apps: rows.map((r) => v.hubAppIn(r, true)) })).apps;
  const gtok = gt.map((x) => v.takeToken(x));
  assert.deepEqual(gtok, ["google", "google-drive", "google-calendar"]);
  assert.deepEqual(v.takeKeys(gtok.join(",")), gtok, "구글 줄의 넘기는 열쇠가 열쇠 꼴에서 버려진다");
  assert.deepEqual(need().takeKeys("_db"), [], "옛 꼴(_db)은 열쇠가 아니다");
});
t("K6 고른 데이터베이스 줄은 차례의 데이터베이스 칸이 된다", () => {
  assert.deepEqual(need().runPlan(null, [DBT("other", { label: "다른 데이터베이스", icon: "database" })]), [{ key: "db:other", kind: "db", label: "다른 데이터베이스", icon: "database", from: "연결 전" }]);
});

const AIT = (icon, label, tone) => ({ key: "ai:" + icon, kind: "ai", icon, label, word: "", tone, pane: "_ai" });
const INL = { claude: true, codex: true };
t("ST1 자료 정리 승인 — 서버가 요구하고 · 클로드가 로그인돼 있고 · 승인이 없으면 맨 앞에 Claude", () => {
  assert.deepEqual(need().seatFor([AIT("claude", "Claude", "on"), AIT("codex", "ChatGPT", "off")], { needed: true, ok: [], have: [] }, INL), { harness: "claude", label: "Claude" });
  assert.deepEqual(need().seatFor([AIT("antigravity", "Gemini", "on"), AIT("codex", "ChatGPT", "on")], { needed: true, ok: [], have: [] }, INL), { harness: "codex", label: "ChatGPT" });
});
t("ST2 ★ 두지 않는다 — 승인이 이미 있다(어느 AI 든) · 서버가 요구하지 않는다 · 현황을 모른다", () => {
  const ai = [AIT("claude", "Claude", "on"), AIT("codex", "ChatGPT", "on")];
  assert.equal(need().seatFor(ai, { needed: true, ok: ["codex"], have: ["codex"] }, INL), null);
  assert.deepEqual(need().seatFor(ai, { needed: true, ok: ["codex"], have: [] }, INL), { harness: "claude", label: "Claude" });
  assert.equal(need().seatFor(ai, { needed: false, ok: [], have: [] }, INL), null);
  assert.equal(need().seatFor(ai, null, INL), null);
});
t("ST3 ★ 로그인한 AI 가 화면에서 승인할 수 없는 것(제미나이 등)뿐이거나 로그인 안 됨이면 두지 않는다", () => {
  assert.equal(need().seatFor([AIT("antigravity", "Gemini", "on"), AIT("claude", "Claude", "off")], { needed: true, ok: [], have: [] }, INL), null);
  assert.equal(need().seatFor([], { needed: true, ok: [], have: [] }, INL), null);
});
//  (#6324 2026-12-20 원준 «로그인 한 번에 그 팝업에서 다 되게 … 그 다음 아예 모달 띄워서 첫번째가 클로드 연결을 한 번 더») AI 카드의 팝업이 로그인 뒤 같은 칸에서 이을 것.
const LN = (o) => { const f = need().loginNext; assert.equal(typeof f, "function", "loginNext 가 없다 — 로그인 뒤 같은 팝업에서 이을 것을 정하지 않는다");
  return f({ ai: "claude", pc: true, central: false, hl: { needed: true, ok: [], have: [] }, inline: INL, wantsServer: false, ...o }); };
t("LX1 ★ 이 PC 의 Claude 로그인 · 서버 로그인 없음 · 승인 필요(세션 로그인 빌려 씀) → 서버 로그인", () => { assert.equal(LN({}), "central"); });
t("LX2 ★ 이 PC 의 Claude · 서버가 곧 쓴다(처음 설정 · 고른 앱) → 승인이 필요 없어도 서버 로그인", () => {
  assert.equal(LN({ hl: { needed: false, ok: [], have: [] }, wantsServer: true }), "central");
  assert.equal(LN({ hl: null, wantsServer: true }), "central");
});
t("LX3 이 PC 의 Claude · 서버가 쓸 일이 없다 · 모른다 → 잇지 않는다", () => {
  assert.equal(LN({ hl: { needed: false, ok: [], have: [] } }), null);
  assert.equal(LN({ hl: null }), null);
  assert.equal(LN({ hl: { needed: true, ok: ["claude"], have: ["claude"] } }), null);
});
t("LX4 ★ 서버의 Claude 로그인이 이미 있거나 방금 했다 — 세션 로그인이 승인도 맡는다(판정이 늦어도 needed) → 잇지 않는다", () => {
  assert.equal(LN({ central: true }), null);
  assert.equal(LN({ pc: false }), null);
  assert.equal(LN({ pc: false, wantsServer: true }), null);
});
t("LX5 ★ 세션 로그인을 빌려 쓰지 않는 워크스페이스(lease false) — 이 PC 로그인 뒤 · 서버 로그인 뒤 모두 승인을 잇는다(서버 로그인은 고른 앱이 쓸 때만)", () => {
  const off = { needed: true, ok: [], have: [], lease: false };
  assert.equal(LN({ hl: off }), "seat");
  assert.equal(LN({ hl: off, wantsServer: true }), "central");
  assert.equal(LN({ hl: off, pc: false }), "seat");
  assert.equal(LN({ hl: off, central: true }), "seat");
});
t("LX6 ★ ChatGPT — 세션 로그인이 승인을 맡지 않는다 → 승인이 필요하면 seat · 아니면 null · 서버 로그인을 잇지 않는다", () => {
  assert.equal(LN({ ai: "codex", pc: false }), "seat");
  assert.equal(LN({ ai: "codex", pc: true, wantsServer: true }), "seat");
  assert.equal(LN({ ai: "codex", pc: false, hl: { needed: true, ok: ["codex"], have: ["codex"] } }), null);
});
t("LX7 ★ 공용 계정의 서버 Claude 로그인은 남의 것까지 바꾼다 → 이어 열지 않는다 · 화면에서 승인할 수 없는 AI → null", () => {
  assert.equal(LN({ shared: true, wantsServer: true }), null);
  assert.equal(LN({ ai: "antigravity", pc: false }), null);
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
t("HN ★ 도우미의 말 — 마지막 사람 말 뒤의 말만 · 턴 끝 표식이나 화면이 잰 조용함이면 기다림 · 도구 중 · 사람 말 뒤면 일하는 중 · 시계를 섞지 않는다", () => {
  const A = (at, text, o = {}) => ({ type: "assistant", timestamp: at, message: { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...(o.tool ? [{ type: "tool_use", id: "t", name: "x", input: {} }] : [])] }, ...(o.side ? { isSidechain: true } : {}) });
  const U = (at, o = {}) => ({ type: "user", timestamp: at, message: { role: "user", content: o.text !== undefined ? o.text : [{ type: "tool_result", tool_use_id: "t", content: "ok" }] }, ...(o.meta ? { isMeta: true } : {}) });
  const SAY = (at, text) => U(at, { text: [{ type: "text", text }] });
  const END = (at) => ({ type: "system", subtype: "turn_duration", timestamp: at });
  const T = (s) => `2026-12-12T05:00:${String(s).padStart(2, "0")}Z`;
  const ms = (s) => Date.parse(T(s));
  const V = need(); const f = V.helperNoteOf; const I = V.HELPER_IDLE_MS;
  assert.equal(V.NOTE_SINCE_SLACK_MS, 60000);
  const failed = { ...A(T(1), "Claude Code can't use your Claude subscription, usually because a payment is past due"), isApiErrorMessage: true, error: "oauth_org_not_allowed", failedResponseHadNoToolCall: true };
  assert.equal(f([failed]).waiting, true);
  assert.equal(f([failed]).retryWith, "codex");
  assert.match(f([failed]).text, /클로드/);
  assert.equal(f([{ ...failed, isApiErrorMessage: false }]).retryWith, undefined);
  assert.equal(f([A(T(0), "", { tool: true }), U(T(0)), failed]).retryWith, undefined);
  assert.equal(f([failed, SAY(T(2), "새 요청")]), null);
  assert.equal(f([]), null, "말이 없는데 말을 지어낸다");
  //  N1 로그인 부탁 뒤 멈춘 판(리니어 실측) — 차례 지시 뒤 말로 끝나고 턴 끝 표식 → 기다림
  const ended = f([SAY(T(0), "리니어 연결해 줘"), A(T(1), "연결을 시작할게요.", { tool: true }), U(T(2)), A(T(3), "리니어에 로그인만 해 주세요."), END(T(4))]);
  assert.deepEqual(ended, { text: "리니어에 로그인만 해 주세요.", at: T(3), waiting: true }, "★ 말로 턴을 끝냈는데 기다린다고 안 한다");
  //  N2 도구를 부르는 중 · 도구 결과 뒤 — 말은 보이되 기다림은 아니다(도구 결과 줄은 사람 말이 아니라 말이 지워지지 않는다)
  assert.equal(f([A(T(1), "상태부터 볼게요.", { tool: true })], { quietMs: I * 9 }).waiting, false, "★ 도구를 부르는 중인데 사람을 기다린다고 한다");
  const afterTool = f([A(T(1), "볼게요.", { tool: true }), U(T(2))], { quietMs: I * 9 });
  assert.deepEqual([afterTool && afterTool.text, afterTool && afterTool.waiting], ["볼게요.", false], "도구 결과를 사람 말로 쳐 말을 지웠거나 기다린다고 한다");
  //  N3 말로 끝났지만 표식이 아직 — 화면이 잰 조용함이 HELPER_IDLE_MS 면 기다림 · 1ms 모자라면 아직(줄의 시각과 화면 시계는 빼지 않는다)
  assert.equal(f([A(T(1), "어느 계정으로 할까요?")], { quietMs: I }).waiting, true, "조용함이 다 지났는데 기다린다고 안 한다");
  assert.equal(f([A(T(1), "어느 계정으로 할까요?")], { quietMs: I - 1 }).waiting, false, "조용함 전에 기다린다고 한다");
  assert.equal(f([A("2099-01-01T00:00:00Z", "미래 시각 줄")], { quietMs: 0 }).waiting, false, "★ 줄의 시각(어긋난 시계)으로 조용함을 쟀다");
  //  N4 ★ 사람이 방금 말했다(말 걸기 · [완료]를 눌렀어요) — 그 앞의 말은 지난 말이다(보이지 않는다)
  assert.equal(f([A(T(1), "물어볼게요."), END(T(2)), SAY(T(3), "그 계정이요")]), null, "★ 사람이 답했는데 지난 물음을 아직 보인다");
  assert.equal(f([A(T(1), "물어볼게요."), END(T(2)), SAY(T(3), "그 계정이요"), A(T(4), "그 계정으로 할게요.", { tool: true })]).text, "그 계정으로 할게요.");
  //  N5 지난 차례(앞 앱)의 말은 새 차례 지시 뒤에 안 보인다 — 새 지시가 기록에 닿기 전엔 sinceMs 로 거른다
  assert.equal(f([SAY(T(0), "깃허브 연결해 줘"), A(T(5), "깃허브 연결을 마쳤어요."), END(T(6)), SAY(T(7), "리니어 연결해 줘")]), null, "★ 앞 앱의 끝 말을 새 앱 줄에 보인다");
  assert.equal(f([A(T(5), "깃허브 연결을 마쳤어요."), END(T(6))], { sinceMs: ms(10) }), null, "이번 차례 전의 말을 보인다");
  assert.equal(f([A("", "시각 모름"), END("")], { sinceMs: ms(10) }).text, "시각 모름", "시각을 모르는 줄을 거른다(거를 근거가 없다)");
  //  N6 부가지(서브에이전트) · 주입 줄은 말로 치지 않는다 — 주입 줄은 사람 말도 아니다
  assert.equal(f([A(T(1), "부가지 말", { side: true })]), null, "부가지 말을 도우미 말로 보인다");
  assert.equal(f([A(T(1), "본말"), U(T(2), { meta: true, text: [{ type: "text", text: "주입" }] })]).text, "본말", "주입 줄을 사람 말로 쳤다");
  assert.equal(f([A(T(1), "본말"), U(T(2), { text: "  " })]).text, "본말", "빈 사람 줄을 사람 말로 쳤다");
  assert.equal(f([A(T(1), "본말"), U(T(2), { text: "문자열 사람 말" })]), null, "문자열 꼴 사람 말을 못 알아봤다");
  //  N7 자르기 — 굵게(**) 걷기 · 빈 줄 줄이기 · 최대 길이에서 «…»
  const M = V.HELPER_NOTE_MAX;
  assert.equal(V.trimHelperNote("**로그인**만 해 주세요\n\n\n\n끝"), "로그인만 해 주세요\n\n끝");
  const long = V.trimHelperNote("가".repeat(M + 50));
  assert.equal(long.length, M); assert.ok(long.endsWith("…"));
  assert.equal(V.trimHelperNote("가".repeat(M)).length, M, "정확히 최대 길이를 잘랐다");
  //  N8 배선 — 창이 화면 시계로 조용함을 재고 · 접어도 읽고 · 새 앱을 보낼 때 지난 말을 지운다
  const hub = readFileSync(path.join(root, "apps/builtin/connect/ui/app.ts"), "utf8");
  assert.match(hub, /\{ sinceMs: RUN\.sentAt \? RUN\.sentAt - NOTE_SINCE_SLACK_MS : 0, quietMs: Date\.now\(\) - noteGrewAt \}/, "창이 조용함을 화면 시계로 재지 않는다");
  //  (상민 2026-12-17) 같은 박자에 도우미가 알린 칸의 끝도 읽는다 — 접어 둔 동안에도 건너뜀이면 다음 칸으로 간다.
  assert.match(hub, /noteTimer = window\.setInterval\(\(\) => \{ if \(sheet\) \{ void readNote\(sid\); void readStep\(sid\); \} \}, NOTE_POLL_MS\);/, "접어 둔 동안 도우미 말 · 칸의 끝을 안 읽는다(띠가 «기다려요» 를 못 말하고, 건너뜀을 알려도 다음 칸으로 안 간다)");
  assert.match(hub, /RUN\.sent = it\.key; RUN\.sentAt = Date\.now\(\); sending = true;\s*note = null;/, "새 앱을 보낼 때 앞 앱의 말을 지우지 않는다");
});
t("HF ★ 도우미 말 이어 읽기 — 처음만 꼬리 · 다음부터 받은 끝부터 · 빈 판은 그대로 · 대화 파일이 갈리거나 줄면 처음부터 · 끝을 못 받으면 꼬리로 남아 겹치지 않는다 · 들고 있는 줄 상한", () => {
  const V = need();
  const L = (n) => JSON.stringify({ type: "assistant", timestamp: "2026-12-12T05:00:00Z", message: { content: [{ type: "text", text: `말${n}` }] } });
  const texts = (f) => f.lines.map((x) => x.message.content[0].text);
  let f = V.noteFeedEmpty();
  assert.equal(V.noteFeedQuery(f), `tail=${V.NOTE_TAIL_BYTES}`, "처음 읽기가 꼬리가 아니다");
  assert.equal(V.NOTE_TAIL_BYTES, 262144);
  //  HF1 꼬리 읽기 — 줄을 들이고 끝 · 파일을 적는다(빈 줄 · 깨진 줄은 버린다)
  let r = V.noteFeedNext(f, { text: L(1) + "\n\n{깨짐\n" + L(2) + "\n", to: 100, bytes: 100, uuid: "c1" });
  assert.deepEqual([r.reset, r.feed.to, r.feed.uuid, texts(r.feed)], [false, 100, "c1", ["말1", "말2"]]);
  f = r.feed;
  assert.equal(V.noteFeedQuery(f), "from=100", "★ 다음 판이 받은 끝부터가 아니다(꼬리 전체를 다시 읽는다)");
  //  HF2 이어 읽기 — 덧붙이고 끝이 나아간다
  r = V.noteFeedNext(f, { text: L(3) + "\n", to: 150, bytes: 150, uuid: "c1" });
  assert.deepEqual([r.feed.to, texts(r.feed)], [150, ["말1", "말2", "말3"]]);
  f = r.feed;
  //  HF3 빈 판(새 줄 없음 · 파일 크기 = 받은 끝) — 그대로, 처음부터 다시 읽지 않는다
  r = V.noteFeedNext(f, { text: "", to: 150, bytes: 150, uuid: "c1" });
  assert.deepEqual([r.reset, r.feed.to, texts(r.feed)], [false, 150, ["말1", "말2", "말3"]], "★ 새 줄이 없는데 처음부터 다시 읽는다");
  //  HF4 대화 파일이 갈렸다(압축 · 새 대화) — 버리고 처음부터. 새 파일이 더 커도(크기로는 못 가른다) uuid 로 가른다
  r = V.noteFeedNext(f, { text: L(9) + "\n", to: 500, bytes: 500, uuid: "c2" });
  assert.deepEqual([r.reset, r.feed.to, r.feed.lines.length], [true, -1, 0], "★ 다른 대화 파일의 줄을 이어 붙였다");
  //  HF5 파일이 줄었다(같은 uuid) — 처음부터 · 같은 크기는 아님(HF3)
  r = V.noteFeedNext(f, { text: "", to: 149, bytes: 149, uuid: "c1" });
  assert.equal(r.reset, true, "파일이 줄었는데 이어 읽는다");
  //  HF6 끝을 못 받았다(헤더 없음) — 꼬리 읽기로 남고, 다음 꼬리 판은 갈아 끼운다(겹치지 않는다)
  r = V.noteFeedNext(V.noteFeedEmpty(), { text: L(1) + "\n", to: NaN, bytes: NaN, uuid: "" });
  assert.equal(r.feed.to, -1);
  assert.equal(V.noteFeedQuery(r.feed), `tail=${V.NOTE_TAIL_BYTES}`);
  r = V.noteFeedNext(r.feed, { text: L(1) + "\n" + L(2) + "\n", to: NaN, bytes: NaN, uuid: "" });
  assert.deepEqual(texts(r.feed), ["말1", "말2"], "★ 꼬리를 다시 읽고 덧붙여 같은 말이 두 번 들어갔다");
  //  HF7 상한 — 정확히 NOTE_KEEP_LINES 개는 다 들고, 하나 넘으면 가장 오래된 것을 버린다
  const K = V.NOTE_KEEP_LINES;
  const many = (n) => Array.from({ length: n }, (_, i) => L(i)).join("\n");
  assert.equal(V.noteFeedNext(V.noteFeedEmpty(), { text: many(K), to: 1, bytes: 1, uuid: "c" }).feed.lines.length, K);
  const over = V.noteFeedNext(V.noteFeedEmpty(), { text: many(K + 1), to: 1, bytes: 1, uuid: "c" }).feed;
  assert.deepEqual([over.lines.length, texts(over)[0]], [K, "말1"], "상한을 넘겨 들거나 새 줄을 버렸다");
});
t("DR1 ★ 바로 연결 칸이 차례 맨 앞 — 고른 순서는 묶음 안에서 · 승인 칸은 AI 칸 앞 · 승인 칸은 받은 대로 싣는다(승인만인 차례 포함)", () => {
  const T = (key, o = {}) => ({ key, label: key, icon: key.split(":")[1], kind: "app", pane: key.split(":")[1], word: "", ...o });
  const seat = { harness: "claude", label: "Claude" };
  const plan = need().runPlan(seat, [T("app:figma"), T("app:slack", { direct: true }), T("app:clickup"), T("app:notion", { direct: true })]);
  assert.deepEqual(plan.map((x) => x.key + (x.way ? ":" + x.way : "")), ["app:slack:direct", "app:notion:direct", "seat:claude", "app:figma", "app:clickup"], "★ AI 를 기다리는 칸이 사람만 하면 되는 칸 앞에 섰다");
  //  승인 칸을 얹을지는 부르는 쪽이 정한다(planNeedsAi) — 여기서 빼면 끝내기 전의 «승인만» 차례가 빈 차례가 된다(격리 리뷰 2026-12-12).
  assert.deepEqual(need().runPlan(seat, []), [{ key: "seat:claude", kind: "seat", label: "Claude", icon: "claude" }], "★ 승인만인 차례가 빈 차례가 됐다(승인 창이 아무것도 시작하지 못한다)");
  assert.deepEqual(need().runPlan(seat, [T("app:slack", { direct: true })]).map((x) => x.key), ["app:slack", "seat:claude"]);
  assert.equal(need().planNeedsAi(need().runPlan(null, [T("app:slack", { direct: true })])), false, "바로 연결만인 차례를 AI 가 필요하다고 한다");
  assert.deepEqual(need().runPlan(seat, [T("app:figma")]).map((x) => x.key), ["seat:claude", "app:figma"], "AI 칸만일 때의 종전 순서가 바뀌었다");
  assert.deepEqual(need().runPlan(null, [T("app:slack", { direct: true }), T("app:slack", { direct: true })]).length, 1, "같은 칸을 두 번 올렸다");
  //  데이터 칸(코드 저장소 · 데이터베이스)은 direct 표시가 있어도 AI 가 맡는다
  const g = need().hubTiles(IN({ apps: [], repos: [], canDb: true, dbs: [] }));
  const odb = g.db.find((x) => x.key === "db:other");
  assert.equal(need().runPlan(null, [{ ...odb, direct: true }])[0].way, undefined, "데이터 칸을 바로 연결로 올렸다");
  assert.deepEqual([need().planNeedsAi(plan), need().planNeedsAi([{ way: "direct" }]), need().planNeedsAi([])], [true, false, false]);
  assert.equal(need().planNeedsAi([{ way: "direct" }, { kind: "login" }, { kind: "seat" }]), false, "(#5999) 로그인 · 승인은 사람이 하는 칸이다");
});
t("DR2 ★ 타일 — 앱 줄에만 «바로 연결» 표시가 실린다(없으면 칸이 없다)", () => {
  const g = need().hubTiles(IN({ apps: [{ app: "slack", label: "Slack", bucket: "off", word: "x", direct: true }, { app: "figma", label: "Figma", bucket: "off", word: "x", direct: false }, { app: "notion", label: "Notion", bucket: "off", word: "x" }] }));
  assert.deepEqual(g.apps.map((x) => [x.key, x.direct ?? null]), [["app:slack", true], ["app:figma", null], ["app:notion", null]]);
});
t("DR3 ★ 허용 화면 주소를 받는 문 — 일곱 앱 · 바로 연결 칸만 · 모르는 앱 · 프로토타입 열쇠는 null", () => {
  const f = need().directStartOf;
  assert.deepEqual(f({ key: "app:slack", way: "direct" }), { app: "slack", path: "/api/ui/me/oauth/connect", body: { server: "slack" } });
  //  (#6539) 구글은 세 줄이다 — 줄마다 그 서비스의 범위만 요청한다(지메일 줄이 드라이브를, 드라이브 줄이 지메일을 요청하지 않는다).
  const G = "/api/ui/org/google/collect/connect";
  assert.deepEqual(f({ key: "app:google", way: "direct" }), { app: "google", path: G, body: { services: ["gmail"] } }, "★ 지메일 줄이 지메일 밖의 권한까지 요청한다");
  assert.deepEqual(f({ key: "app:google-drive", way: "direct" }), { app: "google-drive", path: G, body: { services: ["drive"] } }, "★ 드라이브 줄이 드라이브 밖의 권한까지 요청한다");
  assert.deepEqual(f({ key: "app:google-calendar", way: "direct" }), { app: "google-calendar", path: G, body: { services: ["calendar"] } }, "★ 캘린더 줄이 캘린더 밖의 권한까지 요청한다");
  //  허용 화면 주소는 세 줄 모두 구글의 승인 주소만 받는다.
  for (const a of ["google", "google-drive", "google-calendar"]) {
    assert.equal(need().browserAuthorization(a, "https://accounts.google.com/o/oauth2/v2/auth?state=s1"), true, a);
    assert.equal(need().browserAuthorization(a, "https://slack.com/oauth/v2/authorize?state=s1"), false, a + " — 남의 승인 주소를 받는다");
  }
  assert.deepEqual(["notion", "linear", "outlook", "onedrive", "dropbox"].map((a) => f({ key: "app:" + a, way: "direct" }).path), ["/api/ui/org/notion/collect/connect", "/api/ui/org/linear/collect/connect", "/api/ui/org/outlook/connect", "/api/ui/org/onedrive/connect", "/api/ui/org/dropbox/connect"]);
  assert.equal(f({ key: "app:slack" }), null, "★ 바로 연결 칸이 아닌데 문을 준다(AI 칸이 허용 화면을 연다)");
  for (const k of ["app:figma", "app:constructor", "app:__proto__", "app:toString", "app:google-docs", "db:postgres", "db:other", "seat:claude", "slack"]) assert.equal(f({ key: k, way: "direct" }), null, `모르는 칸에 문을 준다: ${k}`);
  assert.deepEqual(Object.keys(need().DIRECT_START).sort(), ["dropbox", "google", "google-calendar", "google-drive", "linear", "notion", "onedrive", "outlook", "slack"]);
});
// ── (#6921) 수집의 허용 바로 뒤에 AI 직접 사용의 허용 ─────────────────────────────────────
const USE_ROW = (app, o = {}) => need().hubAppIn({ app, label: app, app_ready: true, routes: [{ kind: "app", state: "connect" }], recommended: 0, blocked_before: [], tools_on: true,
  direct_use: { server: app, connected: false, tools: 0 }, ...o }, true);
const USE_TILES = (...rows) => need().hubTiles(IN({ apps: rows })).apps;
t("DU1 ★ 차례 — 노션 · 리니어는 그 앱 바로 뒤에 직접 사용 칸이 선다 · 허용할 것이 없는 앱은 종전 그대로", () => {
  const plan = need().runPlan(null, USE_TILES(USE_ROW("notion"), USE_ROW("slack", { direct_use: undefined }), USE_ROW("linear")));
  assert.deepEqual(plan.map((x) => [x.key, x.way]).sort(), [["app:linear", "direct"], ["app:notion", "direct"], ["app:slack", "direct"], ["use:linear", "direct"], ["use:notion", "direct"]]);
  for (const a of ["notion", "linear"]) assert.equal(plan.findIndex((x) => x.key === "use:" + a), plan.findIndex((x) => x.key === "app:" + a) + 1, "★ 방금 로그인한 앱의 허용이 다른 앱 뒤로 밀렸다");
  assert.equal(need().planNeedsAi(plan), false, "사람이 허용만 하는 칸에 AI 를 요구한다");
});
t("DU2 ★ 칸을 세우지 않는 때 — 이미 끝났다 · 꺼 두었다 · 켤 수 없다 · 문을 모르는 앱 · AI 가 맡는 앱", () => {
  const none = (r) => assert.deepEqual(need().runPlan(null, USE_TILES(r)).map((x) => x.key).filter((k) => k.startsWith("use:")), []);
  none(USE_ROW("notion", { direct_use: { server: "notion", connected: true, tools: 28 } }));
  none(USE_ROW("notion", { tools_on: false }));
  none(USE_ROW("notion", { direct_use: null }));
  none(USE_ROW("outlook"));
  none({ ...USE_ROW("notion"), direct: false });
  assert.equal(need().runPlan(null, USE_TILES(USE_ROW("notion", { direct_use: { server: "notion", connected: true, tools: 0 } }))).length, 2, "★ 로그인은 했는데 도구가 0개인 것을 끝났다고 한다");
});
t("DU3 ★ 끝 — 수집이 연결된 것으로는 끝나지 않고, 허용과 도구가 모두 있어야 끝난다", () => {
  const it = need().runPlan(null, USE_TILES(USE_ROW("notion")))[1];
  const on = { routes: [{ kind: "app", state: "collecting" }] };
  const done = (o) => need().planItemDone(it, USE_TILES(USE_ROW("notion", { ...on, ...o })), null, true);
  assert.equal(done({}), false, "★ 자료 모으기만 켜졌는데 직접 사용까지 끝났다고 한다");
  assert.equal(done({ direct_use: { server: "notion", connected: true, tools: 0 } }), false);
  assert.equal(done({ direct_use: null }), false, "상태를 못 읽었는데 끝났다고 한다");
  assert.equal(done({ direct_use: { server: "notion", connected: true, tools: 28 } }), true);
});
t("DU4 ★ 문과 허용 화면 — 내 계정 연결 문 · 그 서비스의 승인 주소만 평소 브라우저로 보낸다", () => {
  const f = need().directStartOf, b = need().browserAuthorization;
  assert.deepEqual(f({ key: "use:notion", way: "direct" }), { app: "notion", path: "/api/ui/me/oauth/connect", body: { server: "notion" } });
  for (const k of ["use:slack", "use:constructor", "use:", "use:__proto__"]) assert.equal(f({ key: k, way: "direct" }), null, k);
  assert.equal(b("notion", "https://mcp.notion.com/authorize?state=s"), true);
  assert.equal(b("linear", "https://mcp.linear.app/authorize?state=s"), true);
  for (const bad of ["https://mcp.linear.app/authorize?state=s", "https://mcp.notion.com/token?state=s", "https://mcp.notion.com/authorize", "https://mcp.notion.com/authorize?state=s&code=c", "https://mcp.notion.com.evil.invalid/authorize?state=s"]) assert.equal(b("notion", bad), false, bad);
});
t("DU5 앱을 건너뛰면 그 앱의 직접 사용만 함께 건너뛴다", () => {
  const plan = need().runPlan(null, USE_TILES(USE_ROW("notion"), USE_ROW("linear")));
  const at = (k) => plan.find((x) => x.key === k);
  assert.deepEqual(need().directUseSkips(plan, at("app:notion")), ["use:notion"]);
  assert.deepEqual(need().directUseSkips(plan, at("use:notion")), []);
});
t("DR4 ★ 문의 답 풀이 — https 주소만 연다 · 이미 연결됨 · 그 밖은 null", () => {
  const f = need().directAnswer;
  assert.deepEqual(f({ ok: true, authorization_url: "https://slack.com/oauth/v2/authorize?x=1" }), { url: "https://slack.com/oauth/v2/authorize?x=1" });
  assert.deepEqual(f({ url: "https://a.example/x" }), { url: "https://a.example/x" });
  assert.deepEqual(f({ authorized: true, authorization_url: "https://a.example/x" }), { authorized: true });
  for (const bad of ["javascript:alert(1)", "http://a.example/x", "file:///etc/passwd", "data:text/html,x", "", "///x", 7]) {
    assert.equal(f({ authorization_url: bad }), null, `★ https 가 아닌 주소를 브라우저 칸에 연다: ${bad}`);
  }
  for (const bad of [null, undefined, "x", {}, { authorized: "true" }]) assert.equal(f(bad), null);
});
t("DR5 ★ 허용을 마치고 돌아왔나 — 중계 결과 표지(성공 · 실패 사유) · 직결 콜백 · 허용 화면 자체는 아니다", () => {
  const relay = (search) => { const q = new URLSearchParams(search); if (q.get("slack") === "ok") return { ok: true, err: "" }; if (q.get("slack_error") != null) return { ok: false, err: q.get("slack_error") }; return null; };
  const f = (u) => need().directReturned(u, relay);
  assert.deepEqual(f("https://ws.example/ui/?slack=ok#/connect/slack"), { ok: true, err: "" });
  assert.deepEqual(f("https://ws.example/ui/?slack_error=access_denied#/connect/slack"), { ok: false, err: "access_denied" }, "★ 실패로 돌아온 것을 성공으로 읽는다");
  assert.deepEqual(f("https://gw.example/oauth/callback?code=a&state=b"), { ok: true, err: "" });
  assert.deepEqual(f("https://gw.example/oauth/callback/"), { ok: true, err: "" });
  for (const u of ["https://slack.com/oauth/v2/authorize?client_id=1&redirect_uri=https%3A%2F%2Fgw.example%2Foauth%2Fcallback", "https://slack.com/signin", "about:blank", "", "not a url", "https://gw.example/oauth/callback-x"]) {
    assert.equal(f(u), null, `★ 아직 허용 전인 화면을 «돌아왔다» 로 읽는다: ${u}`);
  }
});
t("DR11 ★ 이 워크스페이스가 아닌 곳의 콜백 — 바로 실패(1분 기다리지 않는다) · 콜백 주소를 모르면 종전대로(#6498)", () => {
  const relay = (search) => { const q = new URLSearchParams(search); if (q.get("github") === "ok") return { ok: true, err: "" }; if (q.get("github_error") != null) return { ok: false, err: q.get("github_error") }; return null; };
  const own = "https://new-ws.app.lvly.io/oauth/callback";
  const f = (u, cb = own) => need().directReturned(u, relay, cb);
  //  B3 실제로 난 일 — 깃허브가 설치 뒤 다른 워크스페이스의 콜백으로 보냈다.
  const other = "https://lively-46e3.app.lvly.io/oauth/callback?code=db010b8&installation_id=193996956&setup_action=install&state=a.b.c";
  const bad = f(other);
  assert.equal(bad?.ok, false, "★ 남의 워크스페이스 콜백을 «허용 마치고 돌아옴» 으로 읽어 1분을 기다린다");
  assert.equal(bad?.elsewhere, true, "남의 콜백인데 그 까닭을 표시하지 않는다(문구를 가를 수 없다)");
  //  B2 · B5 같은 출처는 종전처럼 돌아옴 — 호스트 대문자 · 기본 포트 표기 · 끝 슬래시는 같은 출처다
  for (const u of ["https://new-ws.app.lvly.io/oauth/callback?code=a&state=b", "https://NEW-WS.app.lvly.io:443/oauth/callback/", "https://new-ws.app.lvly.io/oauth/callback"]) {
    assert.deepEqual(f(u), { ok: true, err: "" }, `같은 출처를 남의 콜백으로 본다: ${u}`);
  }
  assert.deepEqual(f("https://gw.example/oauth/callback?code=a", "https://GW.example:443/"), { ok: true, err: "" }, "콜백 주소 쪽의 대문자 · 포트 표기");
  //  B6 같은 호스트라도 스킴 · 포트가 다르면 다른 출처
  for (const u of ["http://new-ws.app.lvly.io/oauth/callback?code=a", "https://new-ws.app.lvly.io:8443/oauth/callback?code=a"]) {
    assert.equal(f(u)?.elsewhere, true, `다른 출처를 같은 출처로 본다: ${u}`);
  }
  //  B4 ★ 콜백 주소를 모르면(새로 들인 값이 없음 · 빈 값 · 깨진 값 · 출처 없는 주소) 막지 않는다 — 종전 동작
  for (const cb of [undefined, null, "", "not a url", "about:blank"]) {
    assert.deepEqual(need().directReturned(other, relay, cb), { ok: true, err: "" }, `콜백 주소를 모르는데 남의 콜백이라고 막는다: ${String(cb)}`);
  }
  assert.deepEqual(need().directReturned(other, relay), { ok: true, err: "" }, "콜백 주소를 넘기지 않는 옛 부름이 막힌다");
  //  배선 — 화면은 연결 상태에서 읽은 이 워크스페이스의 콜백 주소를 넘기고, 남의 콜백이면 그 까닭의 문구를 쓴다
  const hub = readFileSync(path.join(root, "apps/builtin/connect/ui/app.ts"), "utf8");
  assert.match(hub, /directReturned\(url, relayReturnOf, hubCallback\(\)\)/, "★ 화면이 콜백 주소를 넘기지 않는다(판정이 늘 종전대로 돈다)");
  assert.match(hub, /prereq\.callback_url/, "화면이 연결 상태의 콜백 주소를 읽지 않는다");
  assert.match(hub, /back\.elsewhere \? HUB_COPY\.directElsewhere/, "남의 콜백인데 일반 실패 문구를 쓴다");
  assert.doesNotMatch(hub, /끝까지 진행했는지 봐 주세요/, "1분 시한 문구가 사용자 탓으로 읽힌다");
  //  B1 중계 결과 표지는 출처와 상관없이 종전 그대로(성공 · 실패 사유)
  assert.deepEqual(f("https://new-ws.app.lvly.io/ui/?github=ok#/connect/github"), { ok: true, err: "" });
  assert.deepEqual(f("https://elsewhere.example/ui/?github_error=denied#/connect/github"), { ok: false, err: "denied" });
  //  B7 허용 전 화면 · 비슷한 경로 · 빈 값은 판정 없음
  for (const u of ["https://github.com/login/oauth/authorize?client_id=1", "https://lively-46e3.app.lvly.io/oauth/callback-x", "https://app.lvly.io/oauth/github/callback?code=a", "", "not a url"]) {
    assert.equal(f(u), null, `아직 돌아오지 않은 화면에 판정을 내린다: ${u}`);
  }
});
t("(#6748) 매니지드 슬랙 — 계정 서버의 시작 주소도 평소 브라우저로 보낸다 · 돌아갈 워크스페이스가 그 서버의 하위일 때만", () => {
  const allow = need().browserAuthorization;
  const gw = "&gw=" + encodeURIComponent("https://ws.app.lvly.io");
  for (const p of ["/oauth/slack/start", "/oauth/slack-agent/start"]) assert.equal(allow("slack", "https://app.lvly.io" + p + "?state=s" + gw + "&with_data=1"), true, p);
  assert.equal(allow("slack", "https://qa.lvly.io/oauth/slack-agent/start?state=s&gw=https%3A%2F%2Fws.qa.lvly.io"), true, "시험 환경");
  for (const [app, u] of [["notion", "https://app.lvly.io/oauth/slack/start?state=s" + gw], ["slack", "https://app.lvly.io/oauth/slack/start?gw=x" + gw],
    ["slack", "https://app.lvly.io/oauth/slack/start?state=s"], ["slack", "https://evil.example/oauth/slack/start?state=s" + gw],
    ["slack", "https://app.lvly.io/oauth/slack/callback?state=s" + gw], ["slack", "http://app.lvly.io/oauth/slack/start?state=s" + gw],
    ["slack", "https://app.lvly.io/oauth/slack/start?state=s&code=c" + gw]]) assert.equal(allow(app, u), false, u);
});
t("기본 브라우저에는 해당 앱의 승인 시작 주소만 보낸다", () => {
  const allow = need().browserAuthorization;
  const page = "https://linear.app/oauth/authorize";
  assert.equal(allow("linear", page + "?state=a"), true);
  assert.equal(allow("slack", page + "?state=a"), false);
  for (const u of [page, page + "?state=a&code=b", page + "?state=a#x", "https://linear.app/oauth/callback?state=a",
    "https://linear.app.example/oauth/authorize?state=a", "https://test@linear.app/oauth/authorize?state=a", "file:///x"]) {
    assert.equal(allow("linear", u), false, u);
  }
});

//  (#6494 상민 2026-12-17 «워크스페이스 주소 아는 사람이 얼마나되겠니 · 슬랙 계정으로 로그인한 후 워크스페이스 선택하는 플로우로»)
//   엣지 표 E1~E19 — 입력(앱 · 브라우저 칸 주소) × 기대(바꿔 실을 이메일 로그인 주소 · 아니면 null). 행마다 단언 하나.
//   실측(2026-12-17, 로그인 안 된 크롬): 허용 화면(oauth/v2/authorize)을 열면 슬랙이 workspace-signin?redir=/oauth?… 로 돌린다(«워크스페이스의 Slack URL을 입력하세요»).
//   signin?redir=<같은 값> 은 «로그인하려면 이메일 주소를 입력하세요»(이메일 · Google · Apple)이고, 그 화면의 로그인 단추들이 같은 redir 을 싣는다.
t("DR9 ★ 슬랙 «워크스페이스의 Slack URL» 화면 → 같은 redir 을 단 이메일 로그인 화면(#6494) · 허용 화면으로 가는 길만 · 다른 앱 · 다른 호스트 · 사람이 고른 주소 입력은 그대로", () => {
  const f = need().slackLoginSwap;
  assert.equal(typeof f, "function", "slackLoginSwap 이 없다");
  const redir = "/oauth?client_id=11.22&scope=channels%3Ahistory&redirect_uri=https%3A%2F%2Fapp.lvly.io%2Foauth%2Fslack%2Fcallback&state=abc&granular_bot_scope=1&team=";
  const wsi = "https://slack.com/workspace-signin?redir=" + encodeURIComponent(redir);
  const login = (u) => { const r = f("slack", u); if (!r) return null; const o = new URL(r); return { at: o.origin + o.pathname, redir: o.searchParams.get("redir") }; };
  //  E1~E4 — 바꿔 싣는다(로그인 화면 · 슬랙이 준 redir 그대로)
  assert.deepEqual(login(wsi), { at: "https://slack.com/signin", redir }, "★ E1 주소 입력 화면을 이메일 로그인 화면으로 바꾸지 않았다(또는 돌아갈 길이 다르다)");
  assert.deepEqual(login("https://slack.com/workspace-signin/?redir=" + encodeURIComponent("/oauth/v2/authorize?client_id=1&state=s")), { at: "https://slack.com/signin", redir: "/oauth/v2/authorize?client_id=1&state=s" }, "E2 끝 빗금 · v2 허용 주소");
  assert.deepEqual(login("https://slack.com/intl/ko-kr/workspace-signin?redir=" + encodeURIComponent("/oauth?client_id=1&state=s")), { at: "https://slack.com/signin", redir: "/oauth?client_id=1&state=s" }, "E3 지역 경로");
  assert.deepEqual(login("https://slack.com/workspace-signin?redir=%2Foauth#x"), { at: "https://slack.com/signin", redir: "/oauth" }, "E4 해시가 붙음");
  //  E5~E19 — 그대로(null)
  for (const [app, u, why] of [
    ["slack", "https://slack.com/workspace-signin", "E5 사람이 로그인 화면의 «워크스페이스 URL을 입력해 보세요» 를 골랐다(redir 없음)"],
    ["slack", "https://slack.com/workspace-signin?redir=", "E6 redir 이 빈 값"],
    ["slack", "https://slack.com/workspace-signin?redir=%2Fmessages", "E7 허용 화면으로 가는 길이 아니다"],
    ["slack", "https://slack.com/workspace-signin?redir=%2Foauthx", "E8 허용 화면이 아니다(/oauth 로 시작만 같다)"],
    ["slack", "https://slack.com/workspace-signin?redir=https%3A%2F%2Fevil.example%2Foauth", "E9 redir 이 바깥 주소다"],
    ["slack", "https://slack.com/signin?redir=" + encodeURIComponent(redir), "E10 이미 이메일 로그인 화면이다"],
    ["slack", "https://slack.com/get-started?redir=%2Foauth#/find", "E11 이미 슬랙의 계정 찾기 화면이다"],
    ["slack", "https://evil.example/workspace-signin?redir=%2Foauth", "E12 슬랙이 아닌 호스트"],
    ["slack", "https://slack.com.evil.example/workspace-signin?redir=%2Foauth", "E13 슬랙처럼 보이는 남의 호스트"],
    ["slack", "https://lvly.slack.com/workspace-signin?redir=%2Foauth", "E14 워크스페이스 하위 호스트는 이 화면이 아니다"],
    ["slack", "http://slack.com/workspace-signin?redir=%2Foauth", "E15 https 가 아니다"],
    ["slack", "https://slack.com/oauth/v2/authorize?client_id=1&state=s", "E16 허용 화면 자체(로그인돼 있으면 여기서 워크스페이스를 고른다)"],
    ["slack", "https://app.slack.com/client/T1", "E17 슬랙 앱 화면"],
    ["notion", wsi, "E18 슬랙이 아닌 칸"],
    ["slack", "not a url", "E19 깨진 주소"], ["slack", "about:blank", "E19 빈 화면"], ["slack", "", "E19 빈 값"],
  ]) {
    assert.equal(f(app, u), null, `${why}: ${app} · ${u} 를 바꿔 싣는다`);
  }
  assert.equal(need().SLACK_LOGIN_SWAPS, 2, "한 시도에 바꿔 싣는 상한이 2 가 아니다(R8)");
});
t("DR10 로그인을 먼저 연 칸 — 슬랙 앱 화면(app.slack.com/client)에 서면 «로그인은 끝났다» 로 읽어 허용 주소로 보낸다 · 로그인 · 허용 화면은 아니다", () => {
  const f = need().directSignedIn;
  assert.equal(f("slack", "https://app.slack.com/client/T0123/C0456"), true);
  assert.equal(f("slack", "https://app.slack.com/client"), true);
  for (const u of ["https://slack.com/signin#/signin", "https://slack.com/signin?redir=%2Foauth", "https://slack.com/workspace-signin", "https://slack.com/oauth/v2/authorize?x=1", "https://app.slack.com/", "https://app.slack.com.evil.example/client", "about:blank", ""]) {
    assert.equal(f("slack", u), false, `★ 로그인 · 허용 전인 화면을 «로그인 끝» 으로 읽는다: ${u}`);
  }
  assert.equal(f("notion", "https://app.slack.com/client/T1"), false, "슬랙이 아닌 칸에서 슬랙 주소를 본다");
});
//  (#6494 상민 2026-12-17 · 원준 2026-12-23 «일반인 입장에서는 헷갈려 · 로그인 퍼널로 보내는 게 아니야?») 평소 브라우저로 여는 슬랙은 이메일 로그인 화면에서 시작한다.
//   로그인 안 된 브라우저에서 허용 주소를 바로 열면 슬랙은 «워크스페이스의 Slack URL» 을 묻는다. 로그인 화면에 허용 주소를 달아 열면 로그인 뒤(이미 로그인했으면
//   목록의 [열기] 뒤) 그 허용 화면으로 간다. 엣지: 허용 주소 → 감싼다 · 계정 서버의 시작 주소 → 그대로(그 서버가 한다) · 이미 로그인 화면 · 남의 호스트 · 깨진 값 → 그대로.
t("DR11 ★ 평소 브라우저로 여는 슬랙의 허용 주소는 이메일 로그인 화면부터 연다 — 같은 허용 주소로 돌아간다 · 그 밖의 주소는 그대로", () => {
  const f = need().slackSignInFirst;
  assert.equal(typeof f, "function", "slackSignInFirst 가 없다");
  const q = "?client_id=11.22&scope=channels%3Ahistory&redirect_uri=https%3A%2F%2Fgw.example.invalid%2Foauth%2Fcallback&state=abc";
  const o = new URL(f("https://slack.com/oauth/v2/authorize" + q));
  assert.deepEqual([o.origin + o.pathname, [...o.searchParams.keys()]], ["https://slack.com/signin", ["redir"]]);
  //  목록의 [열기] 는 redir 을 <팀>.slack.com 에 붙여 연다 — /oauth/v2/authorize 면 슬랙 오류 화면이 떴다(원준 2026-12-24). 슬랙이 스스로 싣는 /oauth 와 그 표지로 보낸다.
  const back = new URL(o.searchParams.get("redir"), "https://slack.com"), want = Object.fromEntries(new URLSearchParams(q));
  assert.equal(back.origin + back.pathname, "https://slack.com/oauth", "★ [열기] 가 슬랙 오류로 끝나는 주소다");
  assert.deepEqual(Object.fromEntries(back.searchParams), { ...want, granular_bot_scope: "1", single_channel: "0", install_redirect: "", tracked: "1", user_default: "0", team: "", original_team: "" }, "★ 로그인 뒤 돌아갈 허용 주소의 값이 다르다");
  //  슬랙은 [열기] 를 누르면 redir 을 풀어 selected_team_id 를 끼워 넣고, 풀 수 없으면 그대로 쓴다. 허용 화면은 모르는 값이 붙으면 «결함이 있습니다» 다(원준 2026-12-25).
  const opened = (signin) => { const r = new URL(signin).searchParams.get("redir"); try { const x = new URL(decodeURIComponent(r), "https://slack.com"); x.searchParams.set("selected_team_id", "T1"); return x.pathname + x.search; } catch { return r; } };
  assert.ok(opened("https://slack.com/signin?redir=" + encodeURIComponent("/oauth?client_id=1")).includes("selected_team_id=T1"), "흉내가 슬랙의 규칙과 다르다");
  const landed = new URL(opened(o.href), "https://acme.slack.com");
  assert.deepEqual([landed.pathname, landed.search], ["/oauth", back.search], "★ [열기] 를 누르면 허용 화면에 모르는 값이 붙는다");
  for (const u of ["https://app.lvly.io/oauth/slack-agent/start?state=s&gw=https%3A%2F%2Fws.app.lvly.io", "https://slack.com/signin?redir=%2Foauth", "http://slack.com/oauth/v2/authorize" + q, "https://slack.com.evil.example/oauth/v2/authorize" + q, "https://evil.example/oauth/v2/authorize" + q, "not a url", ""])
    assert.equal(f(u), u, `그대로 둘 주소를 바꿨다: ${u}`);
});
t("DR6 ★ 바로 연결 칸의 끝 — 연결만 되면 끝(범위를 정할 AI 가 없다 — halfOk)", () => {
  const it = { key: "app:outlook", kind: "app", label: "Outlook", icon: "outlook", way: "direct" };
  const half = [{ key: "app:outlook", tone: "half", linked: true }];
  assert.equal(need().planItemDone(it, half, null, true), true);
  assert.equal(need().planItemDone(it, half, null, false), false, "대조 — 유예 없이는 끝이 아니어야 한다(화면이 바로 연결 칸에만 halfOk 를 준다)");
  assert.equal(need().planItemDone(it, [{ key: "app:outlook", tone: "off", linked: false }], null, true), false, "★ 연결되지 않았는데 끝났다고 한다");
});
t("DR8 ★ 돌아왔을 때 남은 자리를 버리고 다시 시작하나 — 주소를 못 받았다 · 주소가 오래됐다 · 확인 중 · 오류는 그대로", () => {
  const F = need().DIRECT_URL_FRESH_MS, f = need().directStale;
  const d = (o = {}) => ({ url: "https://a.example/x", back: false, err: "", at: 1000, ...o });
  assert.equal(F, 8 * 60_000);
  assert.equal(f(d({ url: "", at: 0 }), 2000), true, "★ 주소를 못 받은 채 남은 자리를 그대로 둔다(«여는 중» 에 갇힌다)");
  assert.deepEqual([f(d(), 1000 + F - 1), f(d(), 1000 + F)], [false, true], "★ 오래된 주소를 다시 쓴다(허용해도 state 만료로 거절된다)");
  assert.equal(f(d({ at: 0 }), 2000), true, "받은 때를 모르는 주소를 믿는다");
  assert.equal(f(d({ back: true, at: 0, url: "" }), 10 * F), false, "확인 중인 자리를 버린다");
  assert.equal(f(d({ err: "막힘", url: "" }), 10 * F), false, "오류를 보이는 자리를 버린다([다시 열기] 가 사라진다)");
  assert.deepEqual([f(null, 1), f(undefined, 1)], [false, false]);
});
t("DR7 돌아온 뒤 기다리는 시한 — 딱 그 시간부터 늦은 것 · 돌아온 때를 모르면 아니다", () => {
  const M = need().DIRECT_BACK_MS, f = need().directBackLate;
  assert.equal(M, 60_000);
  assert.deepEqual([f(1000, 1000 + M - 1), f(1000, 1000 + M), f(1000, 1000 + M + 1)], [false, true, true]);
  assert.deepEqual([f(0, 10 * M), f(null, 10 * M), f(undefined, 10 * M)], [false, false, false], "돌아온 적이 없는데 늦었다고 한다");
});
t("HG ★ «반쯤 됨» 유예 — 처음 본 때가 없으면 아직 · 유예 1ms 전 아직 · 정확히 유예면 지남 · 시계가 거꾸로면 아직", () => {
  const G = need().HALF_GRACE_MS;
  assert.equal(G, 180000, "유예가 3분이 아니다");
  assert.equal(need().halfGraceOver(undefined, 1e6), false);
  assert.equal(need().halfGraceOver(null, 1e6), false);
  assert.equal(need().halfGraceOver(1000, 1000 + G - 1), false, "★ 유예 전에 끝으로 친다");
  assert.equal(need().halfGraceOver(1000, 1000 + G), true, "★ 정확히 유예가 지났는데 아직이라 한다");
  assert.equal(need().halfGraceOver(5000, 1000), false);
  //  반쯤 됨인데 연결이 아니면(linked 거짓 — 다시 로그인만 남은 옛 연결 등) 유예가 지나도 끝이 아니다.
  assert.equal(need().planItemDone(P("app:x"), [{ key: "app:x", tone: "half", linked: false }], null, true), false);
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


// ── #6065 가져오기 — 칸의 얼굴 · 처음 설정 띠 · 웹에서 넘기는 열쇠 ──
t("K1 ★ 넘기는 열쇠 — 앱 키 꼴만 · 소문자 · 겹치지 않게 · 12개까지 · 틀린 것은 하나씩 버린다", () => {
  assert.deepEqual(need().takeKeys("slack,Notion, slack,../x,,a b,github"), ["slack", "notion", "github"]);
  assert.deepEqual(need().takeKeys(null), []); assert.deepEqual(need().takeKeys(""), []);
  assert.equal(need().takeKeys(Array.from({ length: 20 }, (_, i) => "a" + i).join(",")).length, 12);
  assert.deepEqual(need().takeKeys("-x,_y,9z"), ["9z"]);
  assert.deepEqual(need().takeKeys("a".repeat(40) + "," + "b".repeat(41)), ["a".repeat(40)]);
});
t("K2b ★ 내가 꺼 둔 앱의 칸(#5999) — 아랫줄이 «내가 꺼 두었어요» · 고르는 칸이 아니다 · 다른 말은 그대로", () => {
  const off = tile({ tone: "soon", word: "꺼 둔 연결 방법입니다. 다시 켜면 계속 모읍니다" });
  assert.deepEqual(need().tileFace(off, { run: null, picked: false }), { state: "off", mark: null, sub: "내가 꺼 두었어요", act: "" }, "★ 칸만 보고도 내가 끈 것임을 안다(종전: «라이블리가 준비하고 있습니다»)");
  assert.equal(need().pickable(off), false, "★ 내가 꺼 둔 앱을 연결 차례에 올리지 않는다");
  assert.equal(need().needsFix(off), false, "손볼 것으로 세지 않는다");
  assert.equal(need().tileFace(tile({ tone: "soon", word: "라이블리가 준비하고 있습니다" }), { run: null, picked: false }).sub, "라이블리가 준비하고 있습니다", "다른 말은 그대로");
  assert.deepEqual(["꺼 둔 연결 방법입니다", "꺼 둔 연결 방법입니다. 다시 켜면 계속 모읍니다", "연결 전", "", null].map((w) => need().restWord(w)), ["내가 꺼 두었어요", "내가 꺼 두었어요", "연결 전", "", ""]);
  //  목록 줄(rowView)이 내는 말이 이 줄임에 걸린다 — 말이 바뀌면 칸이 긴 말을 그대로 싣는다.
  assert.ok(RV, "connect-routes-view 를 불러오지 못했다");
  const row = RV.rowView({ app: "google", label: "구글", app_ready: false, routes: [{ kind: "app", state: "preparing" }, { kind: "ai", state: "off", off_reason: "member", ai_app: "gmail" }], recommended: 0 });
  assert.equal(need().restWord(row.word), "내가 꺼 두었어요", "★ 서버 응답 → 목록 줄 → 칸 아랫줄이 한 줄로 이어진다");
});
t("K2 ★ 칸의 얼굴 — 연결 전은 체크칸(고르면 sel) · 연결됨은 차례 얼굴보다 앞선다 · 연결 끝 확인 필요는 손볼 것", () => {
  const T = (o) => tile(o);
  assert.deepEqual(need().tileFace(T({ tone: "off", word: "연결 전" }), { run: null, picked: false }).state, "pick");
  assert.deepEqual(need().tileFace(T({ tone: "off", word: "연결 전" }), { run: null, picked: true }).mark, "check");
  assert.equal(need().tileFace(T({ tone: "off", word: "연결 전" }), { run: null, picked: true }).state, "sel");
  assert.equal(need().tileFace(T({ tone: "on", word: "연결됨" }), { run: "doing", picked: false }).state, "ok", "★ 연결됐는데 가져오는 중으로 보인다");
  assert.deepEqual(need().tileFace(T({ tone: "half", word: "연결됨 · 수집 꺼짐", act: "수집 설정", collectionOff: true, linked: true }), { run: null, picked: false }), { state: "fix", mark: "fix", sub: "연결됨 · 수집 꺼짐", act: "수집 설정" });
  //  #6065 시안 — 손볼 칸의 말은 짧게, 로그인이 풀린 칸의 단추는 [다시 로그인]
  assert.deepEqual(need().tileFace(T({ tone: "half", word: "다시 로그인해 주세요", linked: true, act: "다시 연결" }), { run: null, picked: false }), { state: "fix", mark: "fix", sub: "다시 로그인이 필요해요", act: "다시 로그인" });
  assert.equal(need().tileFace(T({ tone: "half", word: "자동 수집이 멈췄습니다", linked: true }), { run: null, picked: false }).sub, "자동 수집이 멈췄어요");
  //  (#6921) 연결됐는데 모이지 않는 아웃룩 — 서버의 까닭이 칸까지 이어진다(«다시 로그인» 이 아니다).
  for (const [code, text, sub] of [
    ["mailbox", "Claude에 연결한 아웃룩 계정이 라이블리 이메일과 다릅니다. 라이블리 이메일과 같은 계정으로 다시 연결해 주세요.", "다른 계정이 연결돼 있어요"],
    ["mailbox-unknown", "Claude에 연결한 아웃룩 계정의 이메일 주소를 확인하지 못했습니다. 이메일 주소가 있는 계정으로 다시 연결해 주세요.", "메일 주소를 확인하지 못했어요"],
    ["stuck", "아웃룩 메일을 이어서 모으지 못하고 있습니다(메일 1통을 못 읽음). 라이블리가 간격을 두고 다시 시도합니다.", "메일을 못 모으고 있어요"],
  ]) {
    const row = need().hubAppIn({ app: "outlook", label: "아웃룩", app_ready: null, routes: [{ kind: "ai", state: "connected", ai_app: "outlook", trouble: { code, text } }], recommended: 0, blocked_before: [] }, true);
    assert.deepEqual(need().tileFace(T({ tone: row.bucket, word: row.word, act: row.act, linked: row.linked }), { run: null, picked: false }), { state: "fix", mark: "fix", sub, act: "원인 보기" }, `★ ${code}`);
  }
  //  팀이 이어 둔 칸 — 표시는 «팀», 아랫줄은 바로 쓴다는 말
  assert.deepEqual(need().tileFace(T({ tone: "on", word: "연결됨" }), { run: null, picked: false, team: true }), { state: "ok", mark: "team", sub: "팀이 연결함 · 바로 씁니다", act: "" });
  //  가져오는 중인 칸은 빙글이 없다(아랫줄 파란 말이 말한다)
  assert.equal(need().tileFace(T({ tone: "off" }), { run: "doing", picked: true }).mark, null);
  //  #6065 시안 — 연결이 안 끝난 확인 필요(다시 로그인)도 손볼 칸이다: 맨 위 알림 · 레일 배지가 세고, 누르면 그 앱만 곧바로 다시 잇는다.
  assert.equal(need().tileFace(T({ tone: "half", word: "다시 로그인", linked: false }), { run: null, picked: false }).state, "fix", "★ 로그인이 풀린 앱이 체크칸으로 숨는다");
  assert.deepEqual(["doing", "turn", "next"].map((r) => need().tileFace(T({ tone: "off" }), { run: r, picked: true }).state), ["doing", "turn", "next"]);
  assert.equal(need().tileFace(T({ tone: "soon", word: "관리자가 먼저" }), { run: null, picked: false }).state, "off");
});
t("K3 연결 전 칸의 아랫줄은 그 앱에서 가져오는 것 — 모르는 앱은 서버의 말", () => {
  assert.equal(need().tileFace(tile({ tone: "off", icon: "slack", pane: "slack", word: "연결 전" }), { run: null, picked: false }).sub, "채널 대화");
  assert.equal(need().tileFace(tile({ tone: "off", icon: "zzz", pane: "zzz", word: "연결 전" }), { run: null, picked: false }).sub, "연결 전");
});
t("K4 ★ 처음 설정 띠 — AI 가 없으면 [나중에 할게요] · 있으면 [홈으로] · 다 됐으면 준비 끝 · 팀이 이어 둔 앱이 있으면 팀 환영", () => {
  assert.deepEqual(need().welcomeFace({ ai: 0, files: 0, apps: 0, team: false }), { title: "wNew", checks: ["cur", "", ""], home: false });
  assert.deepEqual(need().welcomeFace({ ai: 0, files: 0, apps: 2, team: true }), { title: "wTeam", checks: ["cur", "", "done"], home: false });
  assert.deepEqual(need().welcomeFace({ ai: 1, files: 0, apps: 0, team: false }), { title: "wAi", checks: ["done", "cur", "cur"], home: true });
  assert.deepEqual(need().welcomeFace({ ai: 1, files: 3, apps: 1, team: false }), { title: "wAll", checks: ["done", "done", "done"], home: true });
  assert.equal(need().welcomeFace({ ai: 1, files: 1, apps: 0, team: false }).title, "wAi", "★ 경계 — 하나라도 남으면 준비 끝이 아니다");
  //  #6065 — AI 없이 올리기 · 고르기를 먼저 해 둔 사람(셋 다 «지금») · 지난번에 AI 까지 하고 돌아온 사람
  assert.deepEqual(need().welcomeFace({ ai: 0, files: 0, apps: 0, team: false, busy: { files: true, apps: true } }), { title: "wBusy", checks: ["cur", "cur", "cur"], home: false });
  assert.equal(need().welcomeFace({ ai: 1, files: 0, apps: 0, team: false, back: true }).title, "wBack");
  assert.equal(need().welcomeFace({ ai: 1, files: 1, apps: 1, team: false, back: true }).title, "wAll", "다 했으면 이어서가 아니라 준비 끝");
});

t("AO1~AO5 ★ 웹에서 앱을 여는 주소 — 스킴은 계정 서버가 정한다(QA 서버 = lively-qa), 꼴이 어긋나면 lively", () => {
  const WS = "11111111-2222-3333-4444-555555555555";
  //  AO1 — 종전 화면이 만들던 글자 그대로(connect-hub-runtime W1 · B2 가 같은 값을 본다)
  assert.equal(need().appOpenUrl(null, WS, ["slack", "notion"]), "lively://open?ws=11111111-2222-3333-4444-555555555555&take=slack%2Cnotion");
  assert.equal(need().appOpenUrl(undefined, WS, ["db-mysql"]), "lively://open?ws=11111111-2222-3333-4444-555555555555&take=db-mysql");
  //  AO2
  assert.equal(need().appOpenUrl("lively-qa", WS, ["slack"]), "lively-qa://open?ws=11111111-2222-3333-4444-555555555555&take=slack");
  assert.equal(need().appOpenUrl("lively", WS, []), "lively://open?ws=11111111-2222-3333-4444-555555555555");
  //  AO3 — 다른 앱 · 웹 주소 · 스크립트로 보내지 않는다
  for (const bad of ["https", "javascript", "data", "slack", "Lively-QA", "lively_qa", "lively-", "lively-qa:", "lively-" + "a".repeat(21), "", 1, {}, ["lively-qa"]]) {
    assert.ok(need().appOpenUrl(bad, WS, []).startsWith("lively://open"), `받은 값: ${JSON.stringify(bad)}`);
  }
  //  AO4
  assert.equal(need().appOpenUrl("lively-qa", null, []), "lively-qa://open");
  assert.equal(need().appOpenUrl(null, null, ["slack"]), "lively://open?take=slack");
  //  AO5 — 열쇠는 앱이 받는 꼴만(takeKeys 와 같은 거르개)
  assert.equal(need().appOpenUrl(null, null, ["Slack", "../x", "slack", "a b", "github"]), "lively://open?take=slack%2Cgithub");
});

t("AO6 ★ 배선 — 화면은 계정 서버의 스킴으로 appOpenUrl 을 부르고, 앱 주소를 손으로 짓지 않는다", () => {
  const src = readFileSync(path.join(root, "apps/builtin/connect/ui/app.ts"), "utf8");
  assert.match(src, /appOpenUrl\(g\?\.scheme, ws, keys\)/, "앱을 여는 자리가 계정 서버의 스킴을 넘기지 않는다");
  assert.doesNotMatch(src, /['"`]lively:\/\//, "화면이 lively:// 를 손으로 짓는다 — QA 서버에서 운영 앱이 열린다");
});

const LNG = (claude, o) => need().hubTiles({ ai: [{ key: "claude", label: "Claude", loggedIn: true, ...claude }, { key: "codex", label: "ChatGPT", loggedIn: false, central: false, pc: false }],
  apps: [{ app: "google", label: "구글", bucket: "off", word: "", ai: "claude" }, { app: "notion", label: "노션", bucket: "off", word: "", ai: "claude" }, { app: "figma", label: "피그마", bucket: "off", word: "", ai: null },
    { app: "outlook", label: "아웃룩", bucket: "off", word: "", ai: "codex" }, { app: "slack", label: "슬랙", bucket: "off", word: "", direct: true }], repos: [], dbs: [], canDb: false, ...o });
const LNT = (g, ...k) => k.map((x) => g.apps.find((t) => t.pane === x));
t("LN1 ★ AI 로그인이 먼저인가 — 라이블리(중앙)에 없다고 확인됐을 때만", () => {
  const login = (g) => LNT(g, "google")[0].login;
  assert.deepEqual(login(LNG({ central: false, pc: true })), { ai: "claude", label: "Claude", pc: true }, "★ 내 컴퓨터에만 로그인한 사람을 로그인된 것으로 쳤다");
  assert.deepEqual(login(LNG({ loggedIn: false, central: false })), { ai: "claude", label: "Claude", pc: false });
  assert.equal(login(LNG({ central: true, pc: true })), undefined);
  assert.equal(login(LNG({ central: null })), undefined, "★ 모르는데 강요했다");
  assert.equal(login(LNG({})), undefined, "★ 새 칸이 없는 값 — 종전대로");
  assert.equal(login(LNG({}, { ai: null })), undefined, "AI 를 못 읽었다");
  assert.equal(LNT(LNG({ central: false }), "figma")[0].login, undefined, "AI 길이 아닌 앱");
  assert.deepEqual([need().loginNeed(null, []), need().loginNeed("grok", LNG({ central: false }).ai)], [null, null]);
});
t("LN2 ★ 차례 — 바로 연결 → 로그인(AI 마다 하나) → 승인 → 앱", () => {
  const g = LNG({ central: false, pc: true }); const P = (seat, ...k) => need().runPlan(seat, LNT(g, ...k)).map((x) => x.key);
  assert.deepEqual(P(null, "google", "notion"), ["login:claude", "app:google", "app:notion"]);
  assert.deepEqual(P({ harness: "claude", label: "Claude" }, "figma", "google", "outlook", "slack"), ["app:slack", "login:claude", "login:codex", "seat:claude", "app:figma", "app:google", "app:outlook"]);
  assert.deepEqual(P(null, "figma", "slack"), ["app:slack", "app:figma"], "★ AI 길이 아닌 앱만 골랐는데 로그인을 세웠다");
  const item = need().runPlan(null, LNT(g, "google"));
  assert.deepEqual(item, [{ key: "login:claude", kind: "login", label: "Claude", icon: "claude", pc: true }, { key: "app:google", kind: "app", label: "구글", icon: "google", ai: "claude" }]);
  assert.deepEqual(need().runPlan(null, LNT(LNG({ central: true }), "google")), [{ key: "app:google", kind: "app", label: "구글", icon: "google" }], "이미 로그인된 사람의 차례가 달라졌다");
});
t("LN3 · LN4 로그인 칸의 끝은 라이블리의 로그인 · 건너뛰면 그 AI 의 앱만 함께", () => {
  const plan = need().runPlan(null, LNT(LNG({ central: false, pc: true }), "google", "figma", "outlook"));
  const done = (g) => need().planItemDone(plan[0], g.ai, null);
  assert.deepEqual([done(LNG({ central: false, pc: true })), done(LNG({ central: null })), done(LNG({})), done(LNG({ central: true }))], [false, false, false, true], "★ 내 컴퓨터의 로그인을 끝으로 쳤다");
  assert.deepEqual(need().loginSkips(plan, plan[0]), ["app:google"]);
  assert.deepEqual([need().runNotice(plan[0], false, { label: "구글" }), need().runNotice(plan[0], true, null), need().runNotice(plan[0], false, { kind: "seat", label: "Claude" })],
    ["Claude 로그인 끝 · 다음은 구글", "Claude 로그인 건너뜀", "Claude 로그인 끝 · 다음은 Claude 자료 정리"]);
});
t("LN5 ★ 자료 정리 승인 걸음 — 서버가 필요하다고 할 때만", () => {
  const C = { ai: "claude", label: "Claude" }, IN = { claude: true, codex: true }; const S = (hl, ex, ai) => { const x = need().loginSeat(ai || C, hl && { have: [], ...hl }, IN, ex); return x && x.key; };
  assert.deepEqual(need().loginSeat(C, { needed: true, ok: [], have: [] }, IN, true), { key: "seat:claude", kind: "seat", label: "Claude", icon: "claude" });
  assert.deepEqual([S(null, true), S({ needed: false, ok: [] }, true), S({ needed: true, ok: ["claude"] }, true), S({ needed: true, ok: [] }, true, { ai: "grok", label: "Grok" })], [null, null, null, null]);
  assert.deepEqual([S({ needed: true, ok: ["codex"] }, false), S({ needed: true, ok: ["codex"], have: ["codex"] }, true), S({ needed: true, ok: ["codex"], have: ["codex"] }, false)],
    ["seat:claude", "seat:claude", null]);
});
t("LN7 상세의 경로는 그 제공자가 연결됐을 때 끝난다", () => {
  const view = need();
  const tile = LNT(LNG({ central: true }), "google")[0];
  const claude = view.appViaItem(tile, "claude");
  const codex = view.appViaItem(tile, "chatgpt");
  assert.notEqual(claude.key, codex.key);
  assert.match(view.planSay(claude), /liv-connect-claude.*구글.*Claude/);
  assert.match(view.planSay(codex), /구글.*ChatGPT/);
  const state = { ...tile, linked: true, aiRoutes: { claude: { state: "connected" }, chatgpt: { state: "connect" } } };
  assert.equal(view.planItemDone(claude, [state], null), false);
  assert.equal(view.planItemDone(codex, [state], null), false);
  assert.equal(view.planItemDone(codex, [{ ...state, aiRoutes: { chatgpt: { state: "connected" } } }], null), true);
});
t("MS1 ★ 연결 전용 앱도 다른 앱처럼 고를 수 있고, 선택한 제공자를 확인하면 끝난다", () => {
  const v = need();
  const tile = { key: "app:onedrive", kind: "app", icon: "onedrive", pane: "onedrive", label: "원드라이브", tone: "off",
    aiRoutes: { claude: { state: "connected", connectionOnly: true }, chatgpt: { state: "connect", connectionOnly: true } } };
  assert.equal(v.pickable(tile), true, "★ 연결 전용 앱이 다시 고르기에서 빠졌다(#6531)");
  assert.equal(v.pickable({ ...tile, pane: "outlook", direct: true }), true);
  assert.equal(v.tileFace(tile, { run: null, picked: false }).mark, "check", "★ «연결 방법 선택» 같은 칸으로 돌려보낸다");
  assert.equal(v.tileFace(tile, { run: null, picked: false }).sub, "파일 · 폴더");
  assert.equal(v.planItemDone(v.appViaItem(tile, "claude"), [tile], null), true);
  assert.equal(v.planItemDone(v.appViaItem(tile, "chatgpt"), [tile], null), false);
  assert.equal(v.appLinked({ routes: [{ kind: "ai", provider: "chatgpt", connection_only: true, state: "connected" }] }), true);
  assert.equal(v.appLinked({ routes: [{ kind: "ai", provider: "chatgpt", state: "connected" }] }), false);
});
//  ── #6531 연결 전용 앱(아웃룩 · 원드라이브)도 함께 고른다 · 계정은 하나면 묻지 않고, 둘이면 그 앱의 차례에서 묻는다 ──
const MSR = (claude, chatgpt) => ({ aiRoutes: { ...(claude ? { claude: { state: claude, connectionOnly: true } } : {}), ...(chatgpt ? { chatgpt: { state: chatgpt, connectionOnly: true } } : {}) } });
const MSA = (claude, codex) => [{ icon: "claude", tone: claude ? "on" : "off" }, { icon: "codex", tone: codex ? "on" : "off" }];
const MSI = (o = {}) => ({ app: "outlook", label: "아웃룩", bucket: "off", word: "Claude에 앱을 연결해 둘 수 있습니다", linked: false, ai: "claude", ...MSR("connect", "connect"), ...o });
const MSAI = (claude, codex) => [{ key: "claude", label: "Claude", loggedIn: claude, central: claude }, { key: "codex", label: "ChatGPT", loggedIn: codex, central: codex }];
t("MS2 ★ 어느 계정으로 이을까 — 고를 것이 하나면 묻지 않는다(Claude 만 · ChatGPT 만 연결) · 둘이면 차례에서 묻는다", () => {
  const p = need().connectorPick;
  assert.equal(p(MSR("connect", "connect"), MSA(true, false)), "claude", "★ Claude 만 연결돼 있는데 물었다");
  assert.equal(p(MSR("connect", "connect"), MSA(false, true)), "chatgpt", "★ ChatGPT 만 연결돼 있는데 물었다");
  assert.equal(p(MSR("connect", "connect"), MSA(true, true)), null, "둘 다 연결 — 차례에서 묻는다");
  assert.equal(p(MSR("connect", "connect"), MSA(false, false)), null, "둘 다 연결 전 — 차례에서 묻는다(고른 계정의 로그인이 이어진다)");
  //  길이 하나뿐이면 AI 연결과 상관없이 그 길
  assert.equal(p(MSR("connect", null), MSA(false, true)), "claude");
  assert.equal(p(MSR(null, "connect"), MSA(true, true)), "chatgpt");
  //  꺼진 길(관리자가 막음 · 내가 꺼 둠 · 못 읽음)은 고를 것이 아니다
  assert.equal(p(MSR("off", "connect"), MSA(true, true)), "chatgpt", "★ 꺼진 길을 내밀었다");
  assert.equal(p(MSR("off", "off"), MSA(true, true)), null);
  assert.deepEqual(need().connectorProviders(MSR("off", "off")), []);
  //  다시 로그인이 필요한 길이 하나면 그 길 — 이어 둔 연결을 고치는 일이다(연결된 AI 보다 먼저)
  assert.equal(p(MSR("reconnect", "connect"), MSA(true, true)), "claude");
  assert.equal(p(MSR("connect", "reconnect"), MSA(true, false)), "chatgpt");
  assert.equal(p(MSR("reconnect", "reconnect"), MSA(true, false)), "claude", "둘 다 다시 로그인 — 연결된 AI 로");
  //  연결 전용이 아닌 길(구글의 Claude · ChatGPT 길)은 세지 않는다
  assert.equal(p({ aiRoutes: { claude: { state: "connect" }, chatgpt: { state: "connect" } } }, MSA(true, false)), null);
  assert.equal(need().connectionOnlyApp({ aiRoutes: { claude: { state: "connect" } } }), false);
  //  빈 값 · AI 를 못 읽음
  assert.equal(p({}, MSA(true, true)), null);
  assert.equal(p(MSR("connect", "connect"), []), null);
});
t("MS3 ★ 칸 — 정해진 계정과 그 계정의 로그인 · 둘이면 묻기 · 바로 연결 앱은 종전 · 어느 경우든 체크칸", () => {
  const T = (ai, o) => need().hubTiles(IN({ ai, apps: [MSI(o)] })).apps[0];
  let x = T(MSAI(true, false));
  assert.deepEqual([x.connectVia, x.askVia, x.login], ["claude", undefined, undefined]);
  //  서버가 권한 길이 Claude 여도 ChatGPT 만 연결돼 있으면 ChatGPT — 그 로그인을 세우지 않는다
  x = T(MSAI(false, true));
  assert.deepEqual([x.connectVia, x.askVia, x.login], ["chatgpt", undefined, undefined], "★ 연결되지 않은 Claude 로 가거나 Claude 로그인을 세웠다");
  x = T(MSAI(true, true));
  assert.deepEqual([x.connectVia, x.askVia, x.login], [undefined, true, undefined]);
  x = T(MSAI(false, false));
  assert.deepEqual([x.connectVia, x.askVia, x.login], [undefined, true, undefined], "둘 다 연결 전 — 로그인은 고른 뒤에 정한다");
  //  컴퓨터에만 로그인한 ChatGPT — 그 계정이고, 라이블리 로그인이 먼저다
  x = T([{ key: "claude", label: "Claude", loggedIn: false, central: false }, { key: "codex", label: "ChatGPT", loggedIn: true, central: false, pc: true }]);
  assert.deepEqual([x.connectVia, x.login], ["chatgpt", { ai: "codex", label: "ChatGPT", pc: true }]);
  //  바로 연결(라이블리 앱이 준비된 아웃룩) — 종전 그대로(허용 화면)
  x = T(MSAI(true, true), { direct: true });
  assert.deepEqual([x.connectVia, x.askVia], [undefined, undefined]);
  for (const ai of [MSAI(true, false), MSAI(true, true), MSAI(false, false)]) {
    assert.equal(need().tileFace(T(ai), { run: null, picked: false }).state, "pick", "★ 연결 전용 앱 칸이 체크칸이 아니다");
    assert.equal(need().tileFace(T(ai), { run: null, picked: false }).sub, "메일 · 일정");
  }
});
t("MS4 ★ 차례 — 정해진 계정의 길(열쇠는 줄의 열쇠) · 묻는 칸 · 연결 확인용 로그인 · 자료 정리 승인은 모으는 앱이 있을 때만", () => {
  const v = need();
  const g = v.hubTiles(IN({ ai: [{ key: "claude", label: "Claude", loggedIn: true, central: false, pc: true }, { key: "codex", label: "ChatGPT", loggedIn: false, central: false }],
    apps: [MSI(), MSI({ app: "onedrive", label: "원드라이브" }), { app: "google", label: "구글", bucket: "off", word: "", ai: "claude" }] }));
  const [ol, od, gg] = ["outlook", "onedrive", "google"].map((k) => g.apps.find((t) => t.pane === k));
  const p1 = v.runPlan(null, [ol, od]);
  assert.deepEqual(p1.map((x) => [x.key, x.kind, x.via?.provider ?? null, x.ai ?? null, !!x.connectionOnly]), [
    ["login:claude", "login", null, null, true], ["app:outlook", "app", "claude", "claude", true], ["app:onedrive", "app", "claude", "claude", true]]);
  assert.match(v.planSay(p1[1]), /^라이블리 liv-connect-claude 스킬로 아웃룩을 Claude 로 연결해 줘\./, "★ 도우미에게 계정을 정해 맡기지 않았다");
  assert.deepEqual(v.loginSkips(p1, p1[0]), ["app:outlook", "app:onedrive"], "로그인을 건너뛰면 그 계정으로 이을 앱도 함께 남긴다");
  //  모으는 앱(구글)이 같은 로그인을 쓰면 종전 로그인 칸(로그인 뒤 자료 정리 승인을 확인한다)
  const p2 = v.runPlan(null, [gg, ol]);
  assert.deepEqual(p2.map((x) => [x.key, !!x.connectionOnly]), [["login:claude", false], ["app:google", false], ["app:outlook", true]]);
  //  둘 다 연결 — 묻는 칸 하나(로그인 칸 없음)
  const p3 = v.runPlan(null, [v.hubTiles(IN({ ai: MSAI(true, true), apps: [MSI()] })).apps[0]]);
  assert.deepEqual(p3, [{ key: "app:outlook", kind: "app", label: "아웃룩", icon: "outlook", connectionOnly: true, askVia: true }]);
  assert.equal(v.planNeedsAi(p3), true, "고른 뒤에는 도우미가 맡는다");
  //  자료 정리 승인 — 연결 확인으로 끝나는 칸만이면 묻지 않는다 / 모으는 칸이 섞이면 묻는다
  assert.deepEqual([v.planWantsSeat(p1), v.planWantsSeat(p3), v.planWantsSeat(p2)], [false, false, true]);
  assert.equal(v.planWantsSeat([{ key: "app:slack", kind: "app", label: "슬랙", icon: "slack", way: "direct" }]), false, "바로 연결만 — 종전처럼 묻지 않는다");
  //  끝 — 고른 계정의 길이 연결되면 끝(다른 계정의 길은 세지 않는다)
  const at = (claude, chatgpt) => v.planItemDone(p1[1], [{ ...ol, ...MSR(claude, chatgpt) }], null);
  assert.deepEqual([at("connect", "connect"), at("connect", "connected"), at("connected", "connect")], [false, false, true]);
  //  같은 칸 · 같은 열쇠 — 고른 칸이 차례 얼굴 · 건너뜀과 같은 열쇠로 이어진다
  const c = v.connectorItem(ol, "chatgpt");
  assert.deepEqual([c.key, c.via, c.ai, c.connectionOnly], ["app:outlook", { provider: "chatgpt", tileKey: "app:outlook" }, "codex", true]);
});
t("MS5 묻는 말 · 단추 — 을/를 · 둘 다 연결이면 그 사실 · 어려운 말 0", () => {
  const v = need();
  assert.deepEqual(v.askViaWords("아웃룩", 2), { t: "아웃룩을 어느 계정으로 연결할까요?", s: "Claude와 ChatGPT가 모두 연결돼 있어요. 아웃룩을 연결할 계정을 골라 주세요." });
  assert.equal(v.askViaWords("원드라이브", 0).t, "원드라이브를 어느 계정으로 연결할까요?");
  assert.equal(v.askViaWords("원드라이브", 0).s, "원드라이브를 연결하려면 Claude나 ChatGPT 계정이 필요해요. 고른 계정에 로그인하면 이어서 연결해요.");
  assert.equal(v.askViaWords("아웃룩", 1).s, "아웃룩을 Claude나 ChatGPT 계정으로 연결해요. 쓰실 계정을 골라 주세요.", "하나만 연결된 채로 묻는 때 — 사실만 말한다");
  assert.deepEqual(["claude", "chatgpt"].map((x) => v.askViaButton(x)), ["Claude로 연결", "ChatGPT로 연결"]);
  for (const w of [v.askViaWords("아웃룩", 2), v.askViaWords("원드라이브", 0), v.askViaWords("아웃룩", 1), v.askViaWords("", 1)]) {
    for (const x of [w.t, w.s]) assert.doesNotMatch(x, /undefined|null|서버|세션|토큰|방법 선택|\s{2}/, x);
  }
});
//  ── (#6921) 아웃룩 — Claude 의 Microsoft 365 로는 모으고, ChatGPT 의 아웃룩은 연결 확인까지다 ──
//   MX1 둘 다 로그인 · 둘 다 로그인 전이면 묻지 않고 모으는 길(Claude)로 간다 · 모으는 칸이라 자료 정리 승인을 묻는다
//   MX2 ChatGPT 에만 로그인했거나 이어 둔 ChatGPT 연결을 고치는 때는 지금처럼 ChatGPT 로 잇는다(연결 확인까지)
//   MX3 Claude 로 이미 이었으면(다시 로그인 포함) Claude 를 고친다 · Claude 길을 꺼 두었으면 ChatGPT 로 잇는다
//   MX4 연결 전용 앱이 아니다 · 두 길이 모두 연결 전용이거나 모으는 길을 껐으면 연결 전용이다
//   MX5 ChatGPT 에만 이어진 칸은 모으는 앱의 서랍을 열지 않는다(connectedOnly)
const MXR = (claude, chatgpt) => ({ aiRoutes: { claude: { state: claude, app: "outlook" }, ...(chatgpt ? { chatgpt: { state: chatgpt, app: "outlookmail", connectionOnly: true } } : {}) } });
t("MX1~MX5 ★ 아웃룩은 Claude 로 모은다 — 묻지 않고 모으는 길로 · ChatGPT 에만 있으면 그 연결", () => {
  const v = need();
  const T = (ai, claude = "connect", chatgpt = "connect", o = {}) => v.hubTiles(IN({ ai, apps: [MSI({ ...MXR(claude, chatgpt), ...o })] })).apps[0];
  const how = (x) => [x.connectVia ?? null, !!x.askVia, x.login?.ai ?? null];
  assert.deepEqual(how(T(MSAI(true, true))), [null, false, null], "★ MX1 모으는 길이 있는데 어느 계정인지 물었다");
  assert.deepEqual(how(T(MSAI(true, false))), [null, false, null], "MX1 Claude 만");
  assert.deepEqual(how(T(MSAI(false, false))), [null, false, "claude"], "★ MX1 둘 다 로그인 전 — 모으는 길의 로그인부터");
  const plan = v.runPlan(null, [T(MSAI(true, true))]);
  assert.deepEqual(plan, [{ key: "app:outlook", kind: "app", label: "아웃룩", icon: "outlook" }]);
  assert.equal(v.planWantsSeat(plan), true, "★ MX1 모으는 앱인데 자료 정리 승인을 묻지 않는다");
  assert.deepEqual(how(T(MSAI(false, true))), ["chatgpt", false, null], "★ MX2 ChatGPT 에만 로그인한 사람에게 Claude 로그인을 시킨다");
  assert.equal(v.runPlan(null, [T(MSAI(false, true))])[0].connectionOnly, true, "MX2 연결 확인까지다");
  assert.deepEqual(how(T(MSAI(true, true), "connect", "reconnect")), ["chatgpt", false, null], "MX2 이어 둔 연결을 고친다");
  assert.deepEqual(how(T(MSAI(false, true), "reconnect")), [null, false, "claude"], "★ MX3 모으던 길을 두고 ChatGPT 로 잇는다");
  assert.deepEqual(how(T(MSAI(true, true), "off")), ["chatgpt", false, null], "MX3 꺼 둔 길로 잇지 않는다");
  assert.deepEqual(how(T(MSAI(false, false), "connect", null)), [null, false, "claude"], "ChatGPT 길이 없는 워크스페이스");
  assert.deepEqual([v.connectionOnlyApp(MXR("connect", "connect")), v.connectionOnlyApp(MXR("off", "connect")), v.connectionOnlyApp(MSR("connect", "connect"))], [false, true, true], "★ MX4");
  const only = (claude, chatgpt, o = {}) => v.connectedOnly({ ...MXR(claude, chatgpt), ...o });
  assert.deepEqual([only("connect", "connected"), only("connected", "connected"), only("connect", "connected", { own: { linked: true, direct: false } }), only("connect", "connect")], [true, false, false, false], "MX5");
  assert.deepEqual([v.connectedOnly(MSR("connected", "connect")), v.connectedOnly({ aiRoutes: { claude: { state: "connected" } } }), v.connectedOnly({})], [true, false, false], "MX5 연결 전용 앱은 늘 · 다른 앱은 아니다");
});
//  ★ 규칙(#6531) — 서버 길(routes) → 목록 줄(rowView) → 칸(hubAppIn · hubTiles) → 얼굴(tileFace) → 차례(runPlan)를 화면과 같은 길로 지난다.
//   길의 생김새 × 연결된 AI × 서버가 권할 수 있는 «연결» 길마다 — 연결 전인 앱 줄은 체크칸이고, 고르면 그 앱의 차례 칸이 선다.
//   새 앱이나 새 길이 «연결 방법 선택» 같은 칸으로 고르기에서 빠지면 여기서 빨갛게 떨어진다(규칙 문장은 apps/builtin/connect/ui/hub-model.ts pickable 머리말).
t("RULE1 ★ 연결 전인 앱 줄은 길이 어떻게 생겼든 모두 함께 고를 수 있다 — 연결 전용 앱은 고를 것이 하나면 묻지 않는다", () => {
  const v = need();
  const CL = (state, o) => ({ kind: "ai", state, ai_app: "x", ...o });
  const GPT = (state, o) => ({ kind: "ai", provider: "chatgpt", state, ai_app: "x", ...o });
  const CO = { connection_only: true };
  //  지금 서버 표(src/capabilities/connect-status.ts CONNECT_APPS)가 내는 꼴 전부와, 그 둘을 섞은 꼴. 앱 키는 그 꼴의 실제 앱(바로 연결 판정이 앱 키를 본다).
  const shapes = [
    ["slack", "라이블리 앱", [{ kind: "app", state: "connect" }]],
    ["clickup", "개인 토큰", [{ kind: "token", state: "connect" }]],
    ["github", "앱 + 토큰", [{ kind: "app", state: "connect" }, { kind: "token", state: "connect" }]],
    ["google", "앱 준비 중 + Claude", [{ kind: "app", state: "preparing" }, CL("connect")]],
    ["google", "앱 준비 중 + Claude + ChatGPT", [{ kind: "app", state: "preparing" }, CL("connect"), GPT("connect")]],
    ["notion", "앱 + Claude + ChatGPT", [{ kind: "app", state: "connect" }, CL("connect"), GPT("connect")]],
    ["onedrive", "연결 전용 Claude + ChatGPT", [CL("connect", CO), GPT("connect", CO)]],
    ["outlook", "연결 전용 + 앱 준비 중(매니지드)", [{ kind: "app", state: "preparing" }, CL("connect", CO), GPT("connect", CO)]],
    ["outlook", "연결 전용 + 앱 준비됨(셀프호스트)", [{ kind: "app", state: "connect" }, CL("connect", CO), GPT("connect", CO)]],
    ["onedrive", "연결 전용 Claude 만", [CL("connect", CO)]],
    ["onedrive", "연결 전용 ChatGPT 만", [GPT("connect", CO)]],
    ["outlook", "연결 전용 · Claude 를 관리자가 막음", [{ kind: "app", state: "preparing" }, CL("off", { ...CO, off_reason: "blocked" }), GPT("connect", CO)]],
    ["onedrive", "연결 전용 · ChatGPT 를 내가 꺼 둠", [CL("connect", CO), GPT("off", { ...CO, off_reason: "member" })]],
    ["outlook", "연결 전용 · 로그인부터", [{ kind: "app", state: "preparing" }, CL("connect", { ...CO, needs: "claude_login" }), GPT("connect", { ...CO, needs: "chatgpt_login" })]],
    ["outlook", "Claude 로 모음 + 연결 전용 ChatGPT · 앱 준비 중", [{ kind: "app", state: "preparing" }, CL("connect"), GPT("connect", CO)]],
    ["outlook", "Claude 로 모음 + 연결 전용 ChatGPT · 앱 준비됨", [{ kind: "app", state: "connect" }, CL("connect"), GPT("connect", CO)]],
    ["outlook", "Claude 를 내가 꺼 둠 + 연결 전용 ChatGPT", [{ kind: "app", state: "preparing" }, CL("off", { off_reason: "member" }), GPT("connect", CO)]],
    ["zz-new", "처음 보는 앱 · 연결 전용 Claude + ChatGPT", [CL("connect", CO), GPT("connect", CO)]],
    //  (#6546) 드롭박스 — 서버 표가 내는 꼴은 원드라이브와 같다(라이블리 앱 길 없이 Claude · ChatGPT 연결 전용 둘). 앱 키가 바로 연결 판정에 들어가므로 그 키로도 지난다.
    ["dropbox", "드롭박스 · 연결 전용 Claude + ChatGPT", [CL("connect", CO), GPT("connect", CO)]],
    ["dropbox", "드롭박스 · 연결 전용 · Claude 를 관리자가 막음", [CL("off", { ...CO, off_reason: "blocked" }), GPT("connect", CO)]],
  ];
  const AIS = [["AI 없음", false, false], ["Claude 만", true, false], ["ChatGPT 만", false, true], ["둘 다", true, true]];
  let rows = 0;
  for (const [app, shape, routes] of shapes) {
    //  서버가 권할 수 있는 길 — 이어진 길이 없는 꼴이라 «연결» 길 가운데 하나다(src/org/connect-routes.ts recommend). 어느 것을 권해도 같아야 한다.
    const recs = routes.map((r, i) => (r.state === "connect" ? i : -1)).filter((i) => i >= 0);
    assert.ok(recs.length, shape + " — 시험 전제: 연결할 수 있는 길이 없다");
    for (const rec of recs) for (const [who, c, g] of AIS) for (const browser of [true, false]) {
      const blocked = routes.slice(0, rec).map((r, i) => (r.state === "preparing" || r.state === "off" ? i : -1)).filter((i) => i >= 0);
      const a = v.hubAppIn({ app, label: "새 앱", app_ready: !routes.some((r) => r.state === "preparing"), routes, recommended: rec, blocked_before: blocked }, browser);
      const groups = v.hubTiles(IN({ ai: MSAI(c, g), apps: [a] }));
      const tile = [...groups.apps, ...groups.code].find((t) => t.pane === app);
      const at = `${shape} · 권하는 길 ${rec} · ${who} · ${browser ? "브라우저 칸 있음" : "없음"}`;
      assert.ok(tile, at + " — 칸이 없다");
      const face = v.tileFace(tile, { run: null, picked: false });
      assert.equal(face.mark, "check", `${at} — 체크칸이 아니다(${face.state} · ${face.sub})`);
      assert.equal(v.pickable(tile), true, at + " — 고를 수 없다");
      const plan = v.runPlan(null, [tile]);
      const last = plan[plan.length - 1];
      assert.equal(last.key, tile.key, at + " — 고른 앱의 차례 칸이 없다");
      if (v.connectionOnlyApp(tile) && !tile.direct) {
        const can = v.connectorProviders(tile);
        const on = can.filter((p) => (p === "claude" ? c : g)).length;
        const ask = can.length >= 2 && on !== 1;
        assert.equal(!!last.askVia, ask, `${at} — ${ask ? "골라야 하는데 정해 버렸다" : "고를 것이 하나인데 물었다"}`);
        if (!ask) assert.ok(last.via && can.includes(last.via.provider), at + " — 이을 수 없는 계정으로 정했다");
      }
      rows++;
    }
  }
  assert.ok(rows >= 200, "시험한 줄이 너무 적다: " + rows);
});
//  (#6546) 드롭박스 — 원드라이브와 같은 연결 전용 칸이다. 서버가 주는 꼴(두 AI 길 · connection_only)을 화면과 같은 길(hubAppIn)로 세워 본다.
t("DB6546 ★ 드롭박스 칸 — 체크칸 · 아랫줄 «파일 · 폴더» · 바로 연결이 아니다 · 연결 전용 · 선택한 계정의 길이 연결되면 끝", () => {
  const v = need();
  const routes = [{ kind: "ai", state: "connect", ai_app: "dropbox", connection_only: true }, { kind: "ai", provider: "chatgpt", state: "connect", ai_app: "dropbox", connection_only: true }];
  const a = v.hubAppIn({ app: "dropbox", label: "드롭박스", app_ready: false, routes, recommended: 0, blocked_before: [] }, true);
  const tile = v.hubTiles(IN({ ai: MSAI(true, false), apps: [a] })).apps.find((t) => t.pane === "dropbox");
  assert.ok(tile, "드롭박스 칸이 없다");
  const face = v.tileFace(tile, { run: null, picked: false });
  assert.deepEqual({ mark: face.mark, sub: face.sub }, { mark: "check", sub: "파일 · 폴더" }, "★ 드롭박스 칸의 아랫줄이 가져오는 것(파일 · 폴더)이 아니다");
  assert.equal(!!tile.direct, false, "드롭박스는 라이블리 앱 길이 없다 — 바로 연결이 아니다");
  assert.equal(v.connectionOnlyApp(tile), true, "★ 연결 전용 앱이 아니다");
  const plan = v.runPlan(null, [tile]);
  assert.deepEqual(plan.map((it) => [it.key, it.via?.provider ?? null, !!it.askVia]), [["app:dropbox", "claude", false]], "★ Claude 만 연결된 사람 — 묻지 않고 Claude 로 잇는 칸 하나");
  assert.equal(v.planWantsSeat(plan), false, "연결 전용 앱만 고른 차례에 자료 정리 승인을 얹었다");
  const linked = { ...tile, aiRoutes: { claude: { state: "connected", connectionOnly: true }, chatgpt: { state: "connect", connectionOnly: true } } };
  assert.equal(v.planItemDone(v.appViaItem(linked, "claude"), [linked], null), true, "Claude 길이 연결됐는데 끝나지 않는다");
  assert.equal(v.planItemDone(v.appViaItem(linked, "chatgpt"), [linked], null), false, "고르지 않은 계정의 길로 끝냈다");
});
t("LN6 까닭 한 줄 — 까닭마다 다르고, 어려운 말이 없다", () => {
  const R = (o) => need().loginReason("Claude", o);
  const all = [R({ why: "app" }), R({ why: "app", pc: true }), R({ why: "soon", ends: "2026-12-20" }), R({ why: "soon" }), R({ why: "ended", ends: "2026-12-12" }), R({ why: "ended" }), R({ why: "distill" }), R({ why: "pc" }), R({ why: "again" }), R({}), need().seatReason("Claude")];
  assert.equal(new Set(all).size, all.length, "같은 말이 있다");
  for (const s of all) assert.doesNotMatch(s, /서버|중앙|세션|토큰|undefined|NaN/, s);
  assert.match(all[2], /12월 20일에 끝나요/); assert.match(all[3], /곧 끝나요/); assert.match(all[4], /12월 12일에 만료되어 .*멈췄어요/); assert.doesNotMatch(all[5], /월/);
  //  ChatGPT 로는 아직 모으지 않는다(routeCollects) — «모은다» 고 말하지 않는다. 켜지면 그 함수 하나로 Claude 와 같은 말이 된다.
  const G = (o) => need().loginReason("ChatGPT", { ai: "codex", ...o });
  const gpt = [G({ why: "app" }), G({ why: "app", pc: true }), G({ why: "soon", ends: "2026-12-20" }), G({ why: "ended" }), G({ why: "pc" }), G({})];
  assert.equal(new Set(gpt).size, gpt.length);
  for (const s of gpt) { assert.doesNotMatch(s, /모으|모아|서버|중앙|세션|토큰|undefined/, "★ " + s); assert.match(s, /로그인/); }
  assert.deepEqual([need().aiCollects("claude"), need().aiCollects("codex"), need().aiCollects(null)], [true, false, true]);
  assert.deepEqual([R({ why: "zzz" }), R({ why: "zzz", pc: true }), R({ why: "soon", ends: "x" })], [R({}), R({ why: "pc" }), R({ why: "soon" })], "모르는 값에 깨진다");
});

//  (#6505 · 2026-12-17 상민 «피그마 연결 지가 알아서 하다가 끝나니까 갑자기 건너뛰기로 보인거임») 건너뛴 칸이 나중에 «완료» 가 되나 — 앱 · 데이터 칸만,
//   반쯤 됨은 아니다(유예 없음), 로그인 · 승인 칸은 아니다.
t("SK1 ★ 건너뛴 칸이 연결되면 끝 — 앱 on · linked / 반쯤 됨은 유예가 지나도 아니다 / 로그인 · 승인은 아니다 / 데이터는 수가 늘었을 때만", () => {
  const D = (it, tiles, hl) => need().skippedDone(it, tiles, hl ?? null);
  const app = { key: "app:figma", kind: "app", label: "피그마", icon: "figma" };
  assert.equal(D(app, [{ key: "app:figma", tone: "on", linked: true }]), true, "★ 연결됐는데 «건너뜀» 으로 남는다");
  assert.equal(D(app, [{ key: "app:figma", tone: "off", linked: false }]), false, "연결 전인데 «완료» 라 한다");
  assert.equal(D(app, [{ key: "app:figma", tone: "half", linked: true }]), false, "★ 범위를 못 정한 칸이 «완료» 가 된다");
  assert.equal(D(app, []), false, "줄이 사라졌는데 «완료» 라 한다");
  const login = { key: "login:claude", kind: "login", label: "Claude", icon: "claude" };
  assert.equal(D(login, [{ key: "ai:claude", tone: "on", linked: true, central: true }]), false, "★ 미룬 로그인이 «완료» 가 된다");
  const seat = { key: "seat:claude", kind: "seat", label: "Claude", icon: "claude" };
  assert.equal(D(seat, [], { needed: false, ok: [] }), false, "★ 미룬 승인이 «완료» 가 된다");
  const db = { key: "db:supabase", kind: "db", label: "Supabase", icon: "supabase", from: "연결 전" };
  assert.equal(D(db, [{ key: "db:supabase", tone: "on", word: "1곳 연결됨" }]), true, "데이터 칸이 늘었는데 «완료» 가 아니다");
  assert.equal(D({ ...db, from: "1곳 연결됨" }, [{ key: "db:supabase", tone: "on", word: "1곳 연결됨" }]), false, "데이터 칸 수가 그대로인데 «완료» 라 한다");
});
//  건너뛴 다음 말의 머리 — 빈 목록이면 그대로 · 이름이 들고 다음 말이 그대로 뒤에 · 한 줄 · 되찾기(connectSayFrom)는 머리를 걷는다
t("SK2 ★ 건너뛴 다음 말의 머리 — «사용자가 [건너뛰기]를 눌렀어» · 건너뛴 일 · 다음 지시 그대로 / 빈 목록 · 빈 이름은 머리 없음 / 조사 / 되찾기는 머리를 걷는다", () => {
  const next = need().connectSay("클릭업");
  for (const none of [[], [""], ["  "]]) assert.equal(need().connectSaySkipped(none, next), next, "건너뛴 게 없는데 머리를 붙였다 " + JSON.stringify(none));
  const one = need().connectSaySkipped(["피그마 연결"], next);
  assert.ok(one.startsWith("사용자가 [건너뛰기]를 눌렀어"), "★ 머리가 «사용자가 [건너뛰기]를 눌렀어» 로 시작하지 않는다: " + one);
  assert.ok(one.endsWith(next), "다음 지시가 그대로 뒤에 오지 않는다");
  assert.ok(one.slice(0, one.length - next.length).includes("피그마 연결은 "), "머리에 건너뛴 일이 없다(또는 조사가 틀렸다): " + one);
  assert.ok(!one.includes("\n"), "여러 줄 — 입력칸에서 앞줄만 먼저 보내질 수 있다");
  const two = need().connectSaySkipped(["슬랙 연결", "Claude 자료 정리 승인"], next);
  const head2 = two.slice(0, two.length - next.length);
  assert.ok(head2.includes("슬랙 연결") && head2.includes("Claude 자료 정리 승인은 "), "둘을 건너뛰었는데 하나만 말한다: " + head2);
  assert.ok(need().connectSaySkipped(["노트"], next).includes("노트는 "), "받침 없는 이름에 «은» 을 붙였다");
  assert.equal(need().connectSayFrom(one), next, "★ 머리가 붙은 말에서 맡긴 말을 되찾지 못한다");
  assert.equal(need().connectSayFrom(need().connectSaySkipped(["피그마 연결"], need().connectSayVia("구글", "ChatGPT"))), need().connectSayVia("구글", "ChatGPT"));
  assert.equal(need().connectSayFrom("사용자가 [건너뛰기]를 눌렀어 — 피그마 연결은 건너뛴다."), null, "머리만 있는 말을 맡긴 말로 읽었다");
});

// ── 도우미가 알린 칸의 끝(상민 2026-12-17 «여기서 멈출게요 눌렀는데 도우미가 끝나 버림 · 뒤에 앱 많이 남았는데») ──────────────
//  SE1 지금 칸 · 남은 칸 — 끝난 칸 · 건너뛴 칸은 남은 칸에서 빠진다 · 지금 칸 앞의 칸은 남은 칸이 아니다
//  SE2 로그인 · 자료 정리 승인 칸은 이름 뒤에 그 일을 붙인다 / 차례에 없는 칸 → 남은 칸 없음
//  SE3 ★ 건너뜀 · 지금 칸의 끝 · 턴이 끝났다 → 건너뛴다
//  SE4 건너뜀 · 턴이 아직 돈다 · 본 지 45초 안 → 기다린다(도는 턴 한가운데 다음 지시를 넣지 않는다)
//  SE5 ★ 건너뜀 · 턴이 돈다 · 본 지 45초(경계 포함) → 건너뛴다(바쁨 판정이 고장 나도 차례가 멈추지 않게)
//  SE6 ★ 끝의 칸 이름이 지금 칸과 다르다(사람이 먼저 넘겼다) → 아무것도 안 한다 / 이름 없는 끝도
//  SE7 끝냄 → 상태 다시 읽기(턴과 무관)
//  SE8 끝 없음 · 지금 칸 없음 · 이미 처리한 끝 → 아무것도 안 한다
//  red 입증(mutation — 고친 뒤 되돌렸다): 이름 비교를 빼면 SE6 · 기다림 경계를 > 로 바꾸면 SE5 · 처리 표시를 안 보면 SE8 이 빨갛다.
const PI = (key, kind, label) => ({ key, kind, label, icon: key });
t("SE1 지금 칸 · 남은 칸 — 끝난 · 건너뛴 칸은 빠지고, 앞의 칸은 남은 칸이 아니다", () => {
  const { planStepInfo } = need();
  const plan = [PI("app:a", "app", "슬랙"), PI("db:pg", "db", "PostgreSQL"), PI("db:my", "db", "MySQL"), PI("db:gcs", "db", "Google Cloud SQL"), PI("db:rds", "db", "Amazon RDS · Aurora")];
  const gone = (k) => k === "db:gcs" || k === "app:a";
  assert.deepEqual(planStepInfo(plan, plan[1], gone), { label: "PostgreSQL", left: ["MySQL", "Amazon RDS · Aurora"] });
  assert.deepEqual(planStepInfo(plan, plan[4], () => false), { label: "Amazon RDS · Aurora", left: [] }, "마지막 칸인데 남은 칸이 있다");
});
t("SE2 로그인 · 승인 칸은 그 일을 붙인다 / 차례에 없는 칸 → 남은 칸 없음", () => {
  const { planStepInfo, planStepName } = need();
  const plan = [PI("seat:claude", "seat", "Claude"), PI("login:codex", "login", "ChatGPT"), PI("app:notion", "app", "노션")];
  assert.deepEqual(planStepInfo(plan, plan[0], () => false), { label: "Claude 자료 정리 승인", left: ["ChatGPT 로그인", "노션"] });
  assert.equal(planStepName(PI("git:x", "git", "다른 Git 저장소")), "다른 Git 저장소");
  assert.deepEqual(planStepInfo(plan, PI("app:x", "app", "X"), () => false), { label: "X", left: [] });
});
const END = (o = {}) => ({ outcome: "skipped", label: "PostgreSQL", at: 1000, ...o });
const MV = (o = {}) => need().stepEndMove({ ended: END(), cur: "PostgreSQL", turnOver: true, seenMs: 0, handled: false, ...o });
t("SE3 ★ 건너뜀 · 지금 칸 · 턴 끝남 → 건너뛴다", () => {
  assert.equal(MV(), "skip", "★ 도우미가 건너뜀을 알렸는데 다음 칸으로 넘어가지 않는다 — PostgreSQL 에서 멈춘 그 버그");
});
t("SE4 건너뜀 · 턴이 돈다 · 45초 안 → 기다린다", () => {
  assert.equal(MV({ turnOver: false, seenMs: 0 }), "wait");
  assert.equal(MV({ turnOver: false, seenMs: need().STEP_END_WAIT_MS - 1 }), "wait");
});
t("SE5 ★ 건너뜀 · 턴이 돈다 · 45초(경계 포함) → 건너뛴다", () => {
  assert.equal(MV({ turnOver: false, seenMs: need().STEP_END_WAIT_MS }), "skip", "★ 바쁨 판정이 «도는 중» 에 굳으면 차례가 영영 멈춘다");
});
t("SE6 ★ 끝의 칸 이름이 지금 칸과 다르다 → 아무것도 안 한다", () => {
  assert.equal(MV({ cur: "MySQL" }), null, "★ 사람이 먼저 넘긴 칸(PostgreSQL)의 끝으로 MySQL 까지 건너뛰었다");
  assert.equal(MV({ ended: END({ label: null }) }), null, "어느 칸의 끝인지 모르는데 건너뛰었다");
});
t("SE7 끝냄 → 상태 다시 읽기(턴과 무관)", () => {
  assert.equal(MV({ ended: END({ outcome: "done" }) }), "recheck");
  assert.equal(MV({ ended: END({ outcome: "done" }), turnOver: false }), "recheck");
});
t("SE9 배선 — 칸을 맡길 때 · 이어 하기 때 지금 칸을 보내고, 칸의 끝을 서버에서 읽어 건너뜀이면 그 칸을 건너뛰고 다음 칸을 맡긴다", () => {
  const hub = readFileSync(path.join(root, "apps/builtin/connect/ui/app.ts"), "utf8");
  assert.match(hub, /drive!\.start\(connectSaySkipped\([\s\S]{0,200}?planSay\(it\)\), \{ fromWelcome: firstRun, sessionId: RUN\.sessionId,(?: clearAsks: true,)? step: stepOf\(it\) \}\)/, "★ 칸을 맡길 때 지금 칸을 안 보낸다 — 서버가 붙들 칸 · 끝을 묶을 칸이 없다");
  assert.match(hub, /RUN\.skipped\.add\(it\.key\);\n\s+RUN\.told\.add\(it\.key\);[^\n]*\n[\s\S]{0,120}?void advance\(\);/, "★ 도우미가 스스로 건너뛴 칸에 «사용자가 [건너뛰기]를 눌렀어» 머리를 붙인다");
  assert.match(hub, /drive\.start\(text, \{ fromWelcome: firstRun, sessionId: old, retryWith, \.\.\.\(cur \? \{ step: stepOf\(cur\) \} : \{\}\) \}\)/, "이어 하기로 새 도우미를 열 때 지금 칸을 안 보낸다");
  assert.match(hub, /api\('\/api\/ui\/me\/connect\/turn\?session_id=' \+ encodeURIComponent\(sid\)\)/, "칸의 끝을 서버에서 읽지 않는다");
  assert.match(hub, /stepEndMove\(\{ ended: e, cur: planStepName\(it\),/, "지금 칸의 이름으로 끝을 대어 보지 않는다(다른 칸의 끝으로 건너뛴다)");
  assert.match(hub, /if \(move === 'recheck'\) \{ void reloadTiles\(\); return; \}\n\s+RUN\.skipped\.add\(it\.key\);[\s\S]{0,200}?void advance\(\);/, "★ 건너뜀을 받고도 그 칸을 건너뛰고 다음 칸을 맡기지 않는다");
  assert.match(hub, /stepEndSeen = null;[^\n]*\n\s+RUN\.sent = it\.key; RUN\.sentAt = Date\.now\(\); sending = true;/, "새 칸을 맡길 때 앞 칸의 끝 기억을 안 지운다");
  const own = readFileSync(path.join(root, "apps/builtin/connect/ui/run.ts"), "utf8");
  assert.match(own, /if \(o\.step\) body\.step = o\.step;/, "가져오기 문에 지금 칸을 싣지 않는다");
  //  창이 칸을 끝냈을 때(연결됨을 봤다 · 사람이 [건너뛰기]) 서버의 지금 칸도 끝낸다 — 안 끝내면 그 뒤 다른 일(정리 지시)의 턴을 훅이 지난 칸으로 붙든다.
  assert.match(hub, /RUN\.done\.add\(it\.key\);\n\s+closeStep\(it, 'done'\);/, "★ 연결됨을 보고 넘긴 칸을 서버에 끝내지 않는다");
  assert.match(hub, /RUN\.skipped\.add\(c\.key\);\n\s+closeStep\(c, 'skipped'\);/, "★ 사람이 [건너뛰기] 한 칸을 서버에 끝내지 않는다");
  assert.match(hub, /api\('\/api\/ui\/me\/connect\/step', \{ method: 'POST', body: JSON\.stringify\(\{ session_id: sid, app: planStepName\(it\), outcome \}\) \}\)/, "칸 끝내기 문의 주소 · 몸통");
  assert.match(hub, /if \(!sid \|\| !drive \|\| RUN\.sent !== it\.key \|\| it\.way === 'direct' \|\| inlineLoginStep\(it\)\) return;/, "도우미에게 맡기지 않은 칸(바로 연결 · 로그인)까지 서버에 끝낸다");
});
t("SE8 끝 없음 · 지금 칸 없음 · 이미 처리한 끝 → 아무것도 안 한다", () => {
  assert.equal(MV({ ended: null }), null);
  assert.equal(MV({ ended: undefined }), null);
  assert.equal(MV({ cur: null }), null);
  assert.equal(MV({ handled: true }), null, "같은 끝을 두 번 처리했다 — 칸 둘을 건너뛴다");
});

// ── (#6584) 팀 랜딩 온보딩 — 표시가 켜진 워크스페이스의 처음 설정 차례 ──
//  사양 엣지 표
//   TL1 ★ 대상 판정 — on · can_run 이 정확히 true 이고 끝나지 않았을 때만. 대상 아님 · 관리자 아님 · 끝남 · 글자 "true" · 칸 없음 · null · 배열 · 옛 서버의 답({ok:true})은 거짓
//   TL2 ★ 대상이 아니면 빈 차례 — 그리고 종전 차례(runPlan)는 그대로다(바로 연결이 로그인보다 앞 — DR1 · LN2 가 못박는 순서)
//   TL3 ★ 차례 — AI 로그인(라이블리에 로그인된 AI 가 없을 때 · Claude · ChatGPT) → 슬랙 → 슬랙 AI 팀원
//   TL4 AI 하나가 로그인돼 있으면 로그인 칸 없음 · 슬랙이 이미 이어졌으면 슬랙 칸 없음 · 바로 연결을 못 쓰면 AI 가 맡는 슬랙 칸 · 슬랙 줄이 없으면 AI 팀원 칸만 · AI 줄이 없으면 로그인 칸 없음
//   TL5 ★ 로그인은 하나면 된다 — 하나가 끝나면 남은 로그인을 건너뛴다 · 전부 건너뛰면 AI 팀원 칸을 건너뛴다(막힘) · 하나만 건너뛰면 그대로 ·
//       이미 끝난 · 건너뛴 칸은 다시 건드리지 않는다 · 팀 랜딩 차례가 아니면(종전 차례) 아무것도 건너뛰지 않는다
//   TL6 지시문 · 칸 이름 · 끝 판정 — 스킬과 절 이름 · 칸 이름이 session_connect_step 에 적을 이름과 같다 · 줄로는 끝나지 않는다
const TV = () => need();
const TL_ON = { on: true, can_run: true, done: false };
const TL_AI = (o = {}) => [{ icon: "claude", label: "Claude", central: false, ...(o.claude ?? {}) }, { icon: "codex", label: "ChatGPT", central: false, ...(o.codex ?? {}) }];
const TL_SLACK = (o = {}) => ({ key: "app:slack", label: "슬랙", icon: "slack", direct: true, linked: false, tone: "off", ...o });
const tlKeys = (plan) => plan.map((x) => x.key + (x.way ? ":" + x.way : ""));
t("TL1 ★ 팀 랜딩 대상 판정 — on · can_run 이 정확히 true 이고 끝나지 않았을 때만", () => {
  assert.equal(TV().teamLandingOn(TL_ON), true);
  assert.equal(TV().teamLandingOn({ on: true, can_run: true }), true, "done 칸이 없으면 끝나지 않은 것이다");
  for (const bad of [{ on: false }, { on: true, can_run: false, done: false }, { on: true, can_run: true, done: true }, { on: "true", can_run: true }, { on: true, can_run: "true" },
    { on: 1, can_run: 1 }, { can_run: true }, { ok: true }, {}, null, undefined, "on", [TL_ON], true]) {
    assert.equal(TV().teamLandingOn(bad), false, `★ ${JSON.stringify(bad)} 를 대상으로 봤다`);
  }
});
t("TL2 ★ 대상이 아니면 빈 차례 — 종전 차례는 그대로다", () => {
  for (const bad of [{ on: false }, { ok: true }, null, { on: true, can_run: false }, { on: true, can_run: true, done: true }]) {
    assert.deepEqual(TV().teamLandingPlan(bad, TL_AI(), TL_SLACK(), { directOk: true }), [], `★ ${JSON.stringify(bad)} 에서 차례가 섰다`);
  }
  //  종전 차례 — 슬랙(바로 연결)이 로그인보다 앞이다. 팀 랜딩 차례가 생겨도 이 순서는 바뀌지 않는다.
  const T = (key, o = {}) => ({ key, label: key, icon: key.split(":")[1], kind: "app", pane: key.split(":")[1], word: "", ...o });
  const old = TV().runPlan(null, [T("app:google", { login: { ai: "claude", label: "Claude", pc: false } }), T("app:slack", { direct: true })]);
  assert.deepEqual(tlKeys(old), ["app:slack:direct", "login:claude", "app:google"], "★ 종전 차례의 순서가 바뀌었다");
  assert.ok(!old.some((x) => x.kind === "agent"), "★ 종전 차례에 AI 팀원 칸이 섰다");
});
t("TL3 ★ 차례 — AI 로그인 → 슬랙 → 슬랙 AI 팀원", () => {
  const plan = TV().teamLandingPlan(TL_ON, TL_AI(), TL_SLACK(), { directOk: true });
  assert.deepEqual(tlKeys(plan), ["login:claude", "login:codex", "app:slack:direct", "agent:slack"]);
  assert.deepEqual(plan.map((x) => x.kind), ["login", "login", "app", "agent"]);
  assert.deepEqual(plan.at(-1), { key: "agent:slack", kind: "agent", label: "슬랙 AI 팀원", icon: "slack" });
  assert.deepEqual(plan[0], { key: "login:claude", kind: "login", label: "Claude", icon: "claude" });
});
t("TL4 로그인 · 슬랙 칸이 서지 않는 때", () => {
  const P = (ai, slack, directOk = true) => tlKeys(TV().teamLandingPlan(TL_ON, ai, slack, { directOk }));
  assert.deepEqual(P(TL_AI({ codex: { central: true } }), TL_SLACK()), ["app:slack:direct", "agent:slack"], "AI 하나가 로그인돼 있으면 로그인 칸이 없다");
  assert.deepEqual(P(TL_AI({ claude: { central: true } }), TL_SLACK({ linked: true })), ["agent:slack"], "이미 이어진 슬랙");
  assert.deepEqual(P(TL_AI({ claude: { central: true } }), TL_SLACK({ tone: "on" })), ["agent:slack"], "이미 모으는 슬랙");
  assert.deepEqual(P(TL_AI({ claude: { central: true } }), TL_SLACK(), false), ["app:slack", "agent:slack"], "바로 연결을 못 쓰는 셸 — AI 가 맡는 슬랙 칸");
  assert.deepEqual(P(TL_AI({ claude: { central: true } }), TL_SLACK({ direct: false })), ["app:slack", "agent:slack"]);
  assert.deepEqual(P(TL_AI({ claude: { central: true } }), null), ["agent:slack"], "슬랙 줄이 없다");
  assert.deepEqual(P([], TL_SLACK()), ["app:slack:direct", "agent:slack"], "AI 줄을 못 읽었다 — 없는 로그인 칸을 세우지 않는다");
  assert.deepEqual(P([{ icon: "claude", label: "Claude" }, { icon: "grok", label: "Grok" }], TL_SLACK()), ["login:claude", "app:slack:direct", "agent:slack"], "로그인 칸은 Claude · ChatGPT 만");
});
t("TL5 ★ 로그인은 하나면 된다 — 끝나면 남은 로그인을, 전부 건너뛰면 AI 팀원 칸을 건너뛴다", () => {
  const plan = TV().teamLandingPlan(TL_ON, TL_AI(), TL_SLACK(), { directOk: true });
  const S = (done, skipped) => TV().teamLandingSkips(plan, new Set(done), new Set(skipped));
  assert.deepEqual(S([], []), { skip: [] }, "아직 아무것도 하지 않았다");
  assert.deepEqual(S(["login:claude"], []), { skip: ["login:codex"] }, "★ Claude 로 로그인했는데 ChatGPT 로그인을 또 시킨다");
  assert.deepEqual(S(["login:codex"], ["login:claude"]), { skip: [] }, "Claude 를 건너뛰고 ChatGPT 로 로그인했다");
  assert.deepEqual(S(["login:codex"], []), { skip: ["login:claude"] });
  assert.deepEqual(S([], ["login:claude"]), { skip: [] }, "하나만 건너뛰었다 — 다음 로그인이 남았다");
  assert.deepEqual(S([], ["login:claude", "login:codex"]), { skip: ["agent:slack"] }, "★ AI 로그인이 없는데 AI 팀원 칸을 맡긴다");
  assert.deepEqual(S([], ["login:claude", "login:codex", "agent:slack"]), { skip: [] }, "이미 건너뛴 칸을 다시 건너뛴다");
  assert.deepEqual(S(["login:claude", "agent:slack"], ["login:codex"]), { skip: [] });
  //  슬랙 차례에서 [이전] 으로 고르기를 다시 열어 다른 AI 를 눌렀다 — 그 로그인 화면이 저절로 닫히면 안 된다.
  const K = (done, skipped, keep) => TV().teamLandingSkips(plan, new Set(done), new Set(skipped), keep);
  assert.deepEqual(K(["login:claude"], [], "login:codex"), { skip: [] }, "★ 다시 고른 로그인을 건너뛴다");
  assert.deepEqual(K(["login:claude"], [], ""), { skip: ["login:codex"] }, "다시 고르지 않았으면 종전대로 건너뛴다");
  //  팀 랜딩 차례가 아니면(AI 팀원 칸이 없으면) 종전 차례의 로그인 둘을 건드리지 않는다.
  const old = [{ key: "app:slack", kind: "app" }, { key: "login:claude", kind: "login" }, { key: "login:codex", kind: "login" }, { key: "app:google", kind: "app" }];
  assert.deepEqual(TV().teamLandingSkips(old, new Set(["login:claude"]), new Set()), { skip: [] }, "★ 종전 차례의 로그인 칸을 건너뛰었다");
  assert.deepEqual(TV().teamLandingSkips(old, new Set(), new Set(["login:claude", "login:codex"])), { skip: [] });
  //  로그인 칸이 없는 팀 랜딩 차례(AI 가 이미 로그인됨)
  assert.deepEqual(TV().teamLandingSkips([{ key: "agent:slack", kind: "agent" }], new Set(), new Set()), { skip: [] });
});
//  ── (#6783) 가입하며 슬랙에 앱을 먼저 추가한 사람 — 서버가 slack_app.signup 으로 알린다 ──
//   줄(목록)이 아직 옛 값이어도 슬랙 칸이 없다 / signup 이라는 말만 있고 설치 전이면 종전 칸 / 순서 판정은 차례에서 읽는다(저장된 차례도 같다)
t("TL5S ★ 가입하며 앱을 추가했으면 슬랙 칸이 서지 않는다 — AI 로그인 → 슬랙 AI 팀원", () => {
  const P = (app, ai, slack) => tlKeys(TV().teamLandingPlan({ ...TL_ON, slack_app: app }, ai, slack, { directOk: true }));
  const late = TL_SLACK({ own: { linked: false, direct: true } });
  assert.deepEqual(P({ installed: true, signup: true }, TL_AI(), late), ["login:claude", "login:codex", "agent:slack"], "★ 앱을 이미 추가한 사람에게 또 추가하라고 한다");
  assert.deepEqual(P({ installed: true, signup: true }, TL_AI({ claude: { central: true } }), late), ["agent:slack"]);
  for (const app of [{ installed: false, signup: true }, { signup: true }, { installed: true }, { installed: true, signup: "yes" }, undefined]) {
    assert.deepEqual(P(app, TL_AI(), late), ["login:claude", "login:codex", "app:slack:direct", "agent:slack"], `★ 종전 차례가 바뀌었다 — ${JSON.stringify(app)}`);
  }
});
t("TL5T ★ 슬랙이 먼저 끝난 차례인가 — 로그인 칸은 있고 슬랙 칸은 없다", () => {
  const f = TV().teamSlackFirst;
  assert.equal(typeof f, "function", "teamSlackFirst 가 없다");
  const L = { key: "login:claude", kind: "login" }, S = { key: "app:slack", kind: "app" }, A = { key: "agent:slack", kind: "agent" }, N = { key: "app:notion", kind: "app" };
  assert.deepEqual([[L, A], [L, S, A], [S, A], [A], [L, A, N], [A, L, N], [L, S], [L], []].map((p) => f(p)), [true, false, false, false, true, false, false, false, false]);
  assert.equal(f([L, A, S]), true, "리브 칸 뒤의 슬랙은 도구의 칸이다");
  //  로그인 칸이 없는 차례 — 이미 로그인했거나, 다 끝난 뒤(입사 카드) 화면을 새로 열었다. 서버의 말을 리브 칸에 달아 같은 순서를 지킨다.
  const both = { installed: true, signup: true }, done = { ...TL_ON, done: true, mine: true };
  assert.equal(f(TV().teamLandingPlan({ ...TL_ON, slack_app: both }, TL_AI({ claude: { central: true } }), TL_SLACK(), { directOk: true })), true, "★ 이미 로그인한 사람의 순서가 뒤집힌다");
  assert.equal(f(TV().teamEndPlan({ ...done, slack_app: both }, false)), true, "★ 입사 카드에서 새로 열면 순서가 뒤집힌다");
  for (const app of [{ installed: true }, { signup: true }, undefined]) assert.equal(f(TV().teamEndPlan({ ...done, slack_app: app }, false)), false, JSON.stringify(app));
});
t("TL6 지시문 · 칸 이름 · 끝 판정", () => {
  const it = TV().teamLandingPlan(TL_ON, TL_AI({ claude: { central: true } }), null, { directOk: true })[0];
  const say = TV().planSay(it);
  assert.match(say, /^라이블리 liv-connect-slack 스킬의 «슬랙에서 답하는 AI 팀원» 절차대로 슬랙 AI 팀원을 만들어 줘\./, say);
  assert.match(say, /session_connect_step 의 app 에 «슬랙 AI 팀원»/);
  assert.equal(TV().planStepName(it), "슬랙 AI 팀원", "칸 이름 — 도우미가 끝을 알릴 때 적는 이름");
  assert.equal(TV().planItemDone(it, [{ key: "app:slack", tone: "on", linked: true }], null, true), false, "★ 줄(칸 목록)만 보고 AI 팀원 칸을 끝냈다");
  assert.equal(TV().TEAM_AGENT_ITEM_KEY, "agent:slack");
  //  창 본체 — 처음 설정 · 데스크톱 앱에서만 묻고, 못 읽으면 그대로 둔다.
  const hub = readFileSync(path.join(root, "apps/builtin/connect/ui/app.ts"), "utf8");
  assert.match(hub, /if \(onb && firstRun && drive && !picked\.size\) void teamLandingStart\(\)\.finally\(/, "첫 화면의 문");
  assert.match(hub, /try \{ view = await api\('\/api\/ui\/me\/team-onboarding'\); \} catch \(_\) \{ return; \}/, "못 읽으면 종전 화면 그대로");
});

//  ── 슬랙은 Lively 앱 추가 하나로 끝난다 (2026-12-24 원준 «앱 설치만 하면 되게. 따로 추가 연결 누르지 않게») ──
//   TL7 Claude · ChatGPT 에 슬랙을 따로 잇는 칸은 어떤 계정 상태에서도 서지 않는다 / TL9 끝 판정 — Claude 에만 이어진 슬랙은 Lively 앱 추가의 끝이 아니다
const AIR = (claude, chatgpt) => ({ claude: { state: claude, app: "slack" }, ...(chatgpt ? { chatgpt: { state: chatgpt, app: "slack" } } : {}) });
t("TL7 ★ AI 로그인 다음은 곧바로 Lively 앱 추가다 — AI 계정에 슬랙을 따로 잇는 칸은 서지 않는다", () => {
  const P = (ai, r) => tlKeys(TV().teamLandingPlan(TL_ON, ai, TL_SLACK({ aiRoutes: r }), { directOk: true }));
  const routes = [AIR("connect"), AIR("reconnect"), AIR("connected"), AIR("off"), AIR("connect", "connect"), AIR("connect", "connected"), undefined];
  for (const r of routes) {
    assert.deepEqual(P(TL_AI(), r), ["login:claude", "login:codex", "app:slack:direct", "agent:slack"], JSON.stringify(r));
    for (const k of ["claude", "codex"]) assert.deepEqual(P(TL_AI({ [k]: { central: true } }), r), ["app:slack:direct", "agent:slack"], `${k} ${JSON.stringify(r)}`);
  }
});
//  (원준 2026-12-23) 끝 흐름에서 고른 도구는 리브 칸 뒤에 덧붙는다 — 그 칸들은 «AI 계정 · 슬랙» 판정에 들지 않는다.
t("TV ★ 리브 칸 뒤에 덧붙은 칸만 도구의 칸이다 — 그 앞의 로그인은 팀 차례의 것이다", () => {
  const f = TV().teamToolItem;
  assert.equal(typeof f, "function", "teamToolItem 이 없다");
  const plan = [{ key: "login:claude", kind: "login" }, { key: "app:slack", kind: "app" }, { key: "agent:slack", kind: "agent" }, { key: "seat:claude", kind: "seat" }, { key: "app:notion", kind: "app" }];
  assert.deepEqual(plan.map((x) => f(plan, x.key)), [false, false, false, true, true]);
  assert.equal(f(plan, "app:gone"), false, "차례에 없는 칸");
  assert.equal(f(plan.filter((x) => x.kind !== "agent"), "app:notion"), false, "★ 리브 칸이 없는 평소 가져오기의 칸을 도구 단계로 봤다");
  const late = [{ key: "agent:slack", kind: "agent" }, { key: "login:codex", kind: "login" }, { key: "app:notion", kind: "app" }];
  assert.deepEqual(TV().teamLandingSkips(late, new Set(["agent:slack"]), new Set(["login:codex"])), { skip: [] }, "★ 도구 단계의 로그인을 건너뛰었다고 AI 팀원 칸을 건너뛴다");
});
t("TL9 ★ 끝 판정 — Claude 에만 이어진 슬랙은 Lively 앱 추가의 끝이 아니다", () => {
  const app = (a, c) => TV().hubAppIn({ app: "slack", label: "슬랙", app_ready: true, recommended: c === "connected" ? 1 : 0, blocked_before: [], routes: [{ kind: "app", state: a }, { kind: "ai", state: c, ai_app: "slack" }] }, true);
  assert.deepEqual([app("connect", "connected").linked, app("connect", "connected").own, app("collecting", "connect").own], [true, { linked: false, direct: true }, { linked: true, direct: false }]);
  const tile = (a, c) => { const r = app(a, c); return { key: "app:slack", label: "슬랙", icon: "slack", linked: r.linked, tone: r.bucket, direct: r.direct, aiRoutes: r.aiRoutes, own: r.own }; };
  const plan = TV().teamLandingPlan(TL_ON, TL_AI({ claude: { central: true } }), tile("connect", "connected"), { directOk: true });
  assert.deepEqual(tlKeys(plan), ["app:slack:direct", "agent:slack"], "★ Claude 커넥터가 있다고 Lively 앱 추가를 뺐다");
  assert.equal(TV().planItemDone(plan[0], [tile("connect", "connected")], null, true), false);
  assert.equal(TV().planItemDone(plan[0], [tile("collecting", "connected")], null, true), true);
});

//  FP (#6584) 도우미가 오기 전에 미리 여는 첫 화면 — 앱 이름이 아니라 길로 정한다(원준 2026-12-28 «하나 수정하면 모든 다른 앱들도 다 수정해야지»).
//   FP1 ★ 주소 = 연결 스킬이 처음 여는 주소(다르면 도우미의 첫 이동이 사람이 쓰던 화면을 다시 싣는다)
//   FP2 ★ 빠진 앱 없음 — 서버의 토큰 앱 전부 · 데이터베이스 줄 전부(«다른 데이터베이스» 만 예외)   FP3 ★ 길의 상태마다   FP4 ★ 칸까지(AI 계정을 고른 칸 · 연결됨 · 바로 연결)
//   FP5 ★ 깃랩 서버 — 저장소 없음 · 회사 깃랩 하나(https · ssh) · 여러 서버   FP6 사람에게 할 말
const skillMd = (n) => readFileSync(new URL(`../src/org/delivery/connect-skills/${n}.md`, import.meta.url), "utf8");
const fpRow = (app, routes, o = {}) => ({ app, label: app, app_ready: true, recommended: 0, blocked_before: [], routes, ...o });
const fpTiles = (apps, repos = []) => { const g = need().hubTiles({ ai: [{ key: "claude", label: "Claude", loggedIn: true, central: true }], apps: apps.map((a) => need().hubAppIn(a, true)), repos, dbs: [], canDb: true }); return [...g.apps, ...g.code, ...g.db]; };
const fpOf = (tiles, key, it = {}) => need().helperFirstPage({ key, kind: "app", ...it }, tiles.find((x) => x.key === key));
t("FP1 ★ 미리 여는 주소 = 그 앱 연결 스킬이 처음 여는 주소", () => {
  for (const [app, url] of Object.entries(need().TOKEN_FIRST_PAGE)) {
    const first = /browser_navigate \{ url:"(https:[^"]+)"/.exec(skillMd(app))?.[1]?.replace("<호스트>", "gitlab.com");
    assert.equal(first, url, `★ ${app} 의 첫 주소가 스킬과 다르다`);
  }
  for (const [key, url] of Object.entries(need().DATA_FIRST_PAGE)) {
    const md = skillMd(key.startsWith("db:") ? "db" : "git").replaceAll("<호스트>", "gitlab.com");
    assert.ok(md.includes("`" + url + "`"), `★ ${key} 의 첫 주소가 스킬에 없다`);
  }
  assert.equal(/browser_navigate \{ url:"([^"]+)"/.exec(skillMd("claude-connector"))?.[1], need().routeFirstPage({ app: "x" }, { kind: "ai", state: "connect" }));
});
t("FP2 ★ 도우미가 맡는 앱이 빠짐없이 들어 있다", () => {
  const src = readFileSync(new URL("../src/capabilities/connect-status.ts", import.meta.url), "utf8");
  const tokens = [...src.matchAll(/app: "([a-z]+)", label: "[^"]+"[^\n]*routes: \{[^}\n]*token: true/g)].map((m) => m[1]).sort();
  assert.ok(tokens.length >= 5, "서버의 토큰 앱을 읽지 못했다: " + tokens);
  assert.deepEqual(Object.keys(need().TOKEN_FIRST_PAGE).sort(), tokens, "★ 토큰으로 잇는 앱인데 첫 화면이 없다(또는 없는 앱이다)");
  assert.deepEqual(need().DB_KINDS.map((k) => "db:" + k.id).filter((k) => !need().DATA_FIRST_PAGE[k]), ["db:other"], "★ 첫 화면이 없는 데이터베이스 줄");
});
t("FP3 ★ 길의 상태마다 — 지금 시작할 수 있는 길만 연다", () => {
  const f = (r, a = {}) => need().routeFirstPage({ app: "figma", ...a }, r), G = "https://chatgpt.com/apps/gmail/connector_1";
  assert.equal(f({ kind: "token", state: "connect" }), "https://www.figma.com/settings");
  for (const state of ["collecting", "set_scope", "ask_admin", "connected", "off", "preparing"]) for (const kind of ["token", "ai", "app"]) assert.equal(f({ kind, state }), null, kind + " " + state);
  for (const state of ["connect", "reconnect"]) {
    assert.equal(f({ kind: "ai", state }), "https://claude.ai/customize/connectors");
    assert.equal(f({ kind: "ai", provider: "chatgpt", state, ai_connect_url: G }), G);
    assert.equal(f({ kind: "app", state }), null, "바로 연결은 허용 화면이 먼저 열린다");
  }
  for (const u of [undefined, "https://chatgpt.com.evil.test/x", "javascript:1"]) assert.equal(f({ kind: "ai", provider: "chatgpt", state: "connect", ai_connect_url: u }), "https://chatgpt.com");
  const reg = (link) => ({ registration: { steps: [{ text: "a" }, { text: "b", link }] } });
  assert.equal(f({ kind: "app", state: "register" }, reg({ kind: "url", url: "https://linear.app/x" })), "https://linear.app/x");
  assert.equal(f({ kind: "app", state: "register" }, reg({ kind: "slack_manifest" })), null); assert.equal(f({ kind: "app", state: "register" }), null); assert.equal(f(null), null);
});
t("FP4 ★ 서버의 길 → 칸 → 미리 열 주소", () => {
  const CC = "https://claude.ai/customize/connectors", G = "https://chatgpt.com/apps/x/connector_1";
  const both = [{ kind: "ai", state: "connect", connection_only: true }, { kind: "ai", provider: "chatgpt", state: "connect", connection_only: true, ai_connect_url: G }];
  const tiles = fpTiles([fpRow("figma", [{ kind: "token", state: "connect" }]), fpRow("clickup", [{ kind: "token", state: "collecting" }]), fpRow("dropbox", both), fpRow("onedrive", both),
    fpRow("google", [{ kind: "app", state: "preparing" }, { kind: "ai", state: "connect", ai_app: "gmail" }], { recommended: 1 }), fpRow("notion", [{ kind: "app", state: "connect" }]),
    fpRow("github", [{ kind: "token", state: "connect" }]), fpRow("gitlab", [{ kind: "token", state: "connect" }])]);
  assert.equal(fpOf(tiles, "app:figma"), "https://www.figma.com/settings"); assert.equal(fpOf(tiles, "app:clickup"), null, "이미 연결된 앱을 열었다");
  assert.equal(fpOf(tiles, "app:google"), CC); assert.equal(fpOf(tiles, "app:notion", { way: "direct" }), null);
  for (const k of ["app:dropbox", "app:onedrive"]) for (const [provider, url] of [["claude", CC], ["chatgpt", G]]) assert.equal(fpOf(tiles, k, { via: { provider, tileKey: k } }), url, k + provider);
  assert.equal(fpOf(tiles, "app:dropbox", { askVia: true }), null, "계정을 고르기 전에 열었다");
  assert.match(fpOf(tiles, "code:github"), /^https:\/\/github\.com\/settings\/tokens\/new/); assert.match(fpOf(tiles, "code:gitlab"), /^https:\/\/gitlab\.com\//);
  assert.equal(fpOf(tiles, "db:neon", { kind: "db" }), "https://console.neon.tech"); assert.equal(fpOf(tiles, "db:other", { kind: "db" }), null); assert.equal(fpOf(tiles, "code:other", { kind: "git" }), null);
  assert.equal(need().helperFirstPage({ key: "app:gone", kind: "app" }, undefined), null); assert.equal(need().helperFirstPage({ key: "seat:claude", kind: "seat" }, undefined), null);
});
t("FP5 ★ 깃랩은 등록된 저장소의 서버로 연다", () => {
  const at = (repos) => { const u = fpOf(fpTiles([fpRow("gitlab", [{ kind: "token", state: "connect" }])], repos), "code:gitlab"); return u && new URL(u).host; };
  assert.equal(at([]), "gitlab.com"); assert.equal(at(["https://github.com/a/b.git", ""]), "gitlab.com");
  assert.equal(at(["https://gitlab.acme.com/a/b.git"]), "gitlab.acme.com"); assert.equal(at(["git@gitlab.acme.com:a/b.git", "https://u@GitLab.acme.com/c.git"]), "gitlab.acme.com");
  assert.equal(at(["https://gitlab.acme.com/a.git", "https://gitlab.com/b.git"]), null);
});
t("FP6 미리 연 화면의 말 — AI 계정 · 깃랩 · 그 밖", () => {
  const w = need().primedWords;
  assert.match(w("https://claude.ai/customize/connectors"), /Claude 계정/); assert.match(w("https://chatgpt.com"), /ChatGPT 계정/);
  assert.match(w("https://gitlab.com/x"), /회사 깃랩/); assert.doesNotMatch(w("https://gitlab.acme.com/x"), /회사 깃랩/); assert.match(w("https://www.figma.com/settings"), /지금 로그인하시면/);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
