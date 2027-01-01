#!/usr/bin/env node
// #6783 앱이 켜질 때 팀 온보딩 창 자리를 미리 덮는다 — 판정(web/lib/team-boot-rules.ts)과 배선.
//  왜: 온보딩 창이 서기까지 왼쪽 목록과 가져오기 화면이 약 1초 차례로 비쳤다(QA 실측 2026-12-25).
// ── 엣지 표 ──
//  B1 ★ 앱 · 팀 온보딩의 처음 설정 → 덮는다(주소가 비었거나 처음 설정 주소)
//  B2 ★ 그 밖에는 덮지 않는다 — 브라우저 · 팀 아님 · 처음 설정 아님 · 이 기기에서 끝냄 · 워크스페이스 전환 · 갈 화면이 있는 주소 · me 없음 · 옛 서버(값 없음)
//  B3 ★ 셸을 그리기(drawSide) 전에 덮는다
//  B4 ★ 걷는 길 넷 — 온보딩 창이 섰다 · 세울 차례가 없다 · 화면을 불러오지 못했다 · 상한(느린 회선에서 먼저 걷히지 않게 넉넉히)
//  B6 ★ 덮개의 창은 온보딩 창과 같은 자리다
//  B7 ★ 온보딩 도중의 뒤로 가기는 홈으로 나가지 않는다 · 마친 사람과 다른 화면으로 가는 사람은 붙잡지 않는다
//  B5 서버는 처음 설정을 볼 사람에게만 계정 서버에 묻는다
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const js = buildSync({ entryPoints: [path.join(ROOT, "web/lib/team-boot-rules.ts")], bundle: true, format: "esm", write: false }).outputFiles[0].text;
const { teamBootNow, setupHolds, TEAM_BOOT_CLASS, TEAM_BOOT_MAX_MS } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
let n = 0; const t = (name, f) => { f(); n++; console.log("ok -", name); };
const base = { desktop: true, done: false, switched: false, hash: "", me: { first_run: true, team_first_run: true } };

t("B1 ★ 앱에서 팀 온보딩의 처음 설정이면 덮는다", () => {
  for (const hash of ["", "#", "#/", "#/welcome", "#/welcome?resume=1"]) assert.equal(teamBootNow({ ...base, hash }), true, hash);
  assert.equal(teamBootNow({ ...base, me: { first_run: true, team_first_run: null } }), true, "★ 서버가 아직 모르는데(null) 덮지 않아 가져오기 화면이 드러났다(원준 QA 2026-12-28)");
  assert.equal(teamBootNow({ ...base, me: { first_run: true, team_first_run: false, personal_first_run: true } }), true, "★ 개인용 리브도 온보딩 창이 설 때까지 덮는다(#6584)");
});
t("개인용 첫 가입은 웹에서도 온보딩을 준비하고 팀 흐름은 그대로 둔다", () => {
  const personal = { ...base, desktop: false, hash: "#/welcome", me: { first_run: true, personal_first_run: true, team_first_run: false } };
  assert.equal(teamBootNow(personal), true);
  assert.equal(teamBootNow({ ...personal, done: true }), false);
  assert.equal(teamBootNow({ ...personal, hash: "#/s/project" }), false);
  assert.equal(teamBootNow({ ...base, desktop: false }), false);
});
t("B2 ★ 그 밖에는 덮지 않는다", () => {
  const no = { 브라우저: { desktop: false }, 끝냄: { done: true }, 전환: { switched: true }, 세션주소: { hash: "#/s/box-1" }, 가져오기주소: { hash: "#/connect/slack" },
    팀아님: { me: { first_run: true, team_first_run: false } }, 옛서버: { me: { first_run: true } }, 처음아님: { me: { first_run: false, team_first_run: true } }, 모름: { me: null } };
  for (const [k, v] of Object.entries(no)) assert.equal(teamBootNow({ ...base, ...v }), false, k);
});
t("B3 ★ 셸을 그리기 전에 덮는다", () => {
  const m = read("web/v2/main.ts"), boot = m.indexOf("export async function bootV2"), cover = m.indexOf("coverTeamBoot(wsSwitched)", boot), draw = m.indexOf("drawSide(); // 데이터 전", boot), show = m.indexOf("root.hidden = false;", boot);
  assert.ok(boot > 0 && cover > boot && cover < show && cover < draw, `boot ${boot} cover ${cover} show ${show} draw ${draw}`);
});
t("B4 ★ 걷는 길 넷이 다 있다", () => {
  const hub = read("apps/builtin/connect/ui/app.ts"), css = read("public/styles/41-onboarding.css");
  const sheet = hub.slice(hub.indexOf("function paintSheet(): void {"), hub.indexOf("if (!on) return;", hub.indexOf("function paintSheet(): void {")));
  assert.match(sheet, /data(set)?\.cover === 'true'\) \{ backdrop\.fill\(\); teamBootOff\(\); \}/, "★ 온보딩 창이 섰는데 덮개가 남는다");
  const show = hub.slice(hub.indexOf("  function firstShow(): void {"), hub.indexOf("let hlWait"));
  assert.match(show, /void teamLandingStart\(\)\.finally\(\(\) => \{ if \(!planLive\(\) \|\| !guided\(\)\) teamBootOff\(\); \}\);\s+else teamBootOff\(\);/, "★ 세울 차례가 없는데 덮개가 남는다");
  assert.ok(hub.includes(`function teamBootOff(): void { document.body.classList.remove('${TEAM_BOOT_CLASS}'); }`));
  assert.match(read("web/v2/team-boot.ts"), /setTimeout\(\(\) => \{ document\.body\.classList\.remove\(TEAM_BOOT_CLASS\); wait\.remove\(\); \}, TEAM_BOOT_MAX_MS\)/);
  assert.ok(TEAM_BOOT_MAX_MS > 60_400 && TEAM_BOOT_MAX_MS <= 90_000, "★ 끊긴 요청을 한 번 더 묻는 동안(30초 두 번) 덮개가 먼저 걷혀 가져오기 뼈대가 드러난다(QA 실측 2026-12-25)");
  assert.match(read("web/app-ui.ts"), /errorNote\(e, '화면을 불러오지 못했습니다\. 새로고침해 주세요'\)\); document\.body\.classList\.remove\(TEAM_BOOT_CLASS\);/, "★ 불러오지 못했는데 덮개가 남는다");
  assert.ok(css.includes(`body.${TEAM_BOOT_CLASS}::before`) && css.includes(`body.${TEAM_BOOT_CLASS}::after`));
});
t("B5 처음 설정을 볼 사람에게만 묻는다", () => {
  assert.match(read("src/capabilities/whoami.ts"), /const teamFirst = \(welcome as \{ firstRun\?: boolean \}\)\.firstRun \? await teamOnboardingMark\(\) : false;/);
});
t("B6 ★ 덮개의 창은 온보딩 창과 같은 자리다 — 맨 윗줄 높이만 다른 이름으로 받는다", () => {
  const css = read("public/styles/41-onboarding.css"), hub = read("apps/builtin/connect/ui/connect.css");
  const cover = [...css.matchAll(/body\.team-boot::after \{[^}]*?inset: ([^;]+);/g)].map((m) => m[1].replaceAll("var(--v2-desk-tb, 42px)", "TB"));
  const sheet = [...hub.matchAll(/\.cnh\[data-cover="true"\] > \.cnh-sheet \{[^}]*?inset: ([^;]+);/g)].map((m) => m[1].replaceAll("var(--v2-tb-h, 0px)", "TB"));
  assert.equal(cover.length, 3); assert.deepEqual(cover, sheet, "★ 창이 설 때 자리가 튄다");
  assert.match(read("web/v2/team-boot.ts"), /announceDeskTitlebar\(\);[^\n]*\n  document\.body\.classList\.add/);
});
t("B7 ★ 온보딩 도중에 뒤로 가도 홈이 드러나지 않는다 — 마치거나 미룬 사람과 다른 화면으로 가는 사람은 붙잡지 않는다", () => {
  for (const to of ["#/", "#", "", "#/?x=1"]) for (const from of ["#/welcome", "#/welcome?resume=1"]) assert.equal(setupHolds({ locked: true, from, to }), true, `★ ${from} 에서 ${to || "빈 주소"}`);
  for (const [k, v] of Object.entries({ 마침: { locked: false }, 다른화면: { to: "#/s/box-1" }, 가져오기: { to: "#/connect" }, 그대로: { to: "#/welcome" }, 홈에있던사람: { from: "#/" }, 가져오기에있던사람: { from: "#/connect/slack" } }))
    assert.equal(setupHolds({ locked: true, from: "#/welcome", to: "#/", ...v }), false, k);
  const m = read("web/v2/main.ts"), on = m.indexOf("async function onHash()"), hold = m.indexOf("if (setupHolds({ locked: !!at.setupLock, from: at.route, to: hash })) { suppressHash++; location.hash = at.route; return; }", on);
  assert.ok(on > 0 && hold > on && hold < m.indexOf("SHARE_GUIDE_ROUTE.test(hash)", on), "★ 주소가 바뀌었을 때 맨 먼저 묻지 않는다");
  //  마치거나 미루는 길은 잠금을 풀고 나서 홈으로 간다 — 순서가 바뀌면 다 마친 사람이 온보딩에 갇힌다.
  const hub = read("apps/builtin/connect/ui/app.ts"), done = hub.indexOf("async function finishOnce("), off = hub.indexOf("opts.onFirstRun?.();", done), home = hub.indexOf("location.hash = '#/';", done);
  assert.ok(done > 0 && off > done && home > off, "★ 잠금을 풀기 전에 홈으로 간다");
});
t("B8 ★ 온보딩 창도 마치면 잠금을 푼다 — 안 풀면 B7 이 [슬랙 열기] 뒤의 홈까지 되돌려 마지막 장에 갇힌다(QA 실측 2026-12-25)", () => {
  const m = read("apps/builtin/connect/ui/main.ts"), modes = [...m.matchAll(/renderConnectHub\([^;]*?\{\s*mode: '(onboarding|normal)'[^;]*?\}\);/g)];
  assert.deepEqual(modes.map((x) => x[1]).sort(), ["normal", "onboarding"]);
  for (const x of modes) assert.match(x[0], /[\s,]onFirstRun[,\s}]/, `★ ${x[1]} 창이 잠금을 풀지 않는다`);
  assert.match(m, /const onFirstRun = \(\): void => desk!\.lock\(!!hub\?\.firstRun\(\)\);/);
});
console.log(`team-boot: ${n} 통과`);
