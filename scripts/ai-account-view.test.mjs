// AI 계정 칸의 [로그아웃] — 세울지 · 확인 창의 글(web/lib/ai-account-view.ts) + 그 잣대가 화면에 이어졌나 (#5999 · 윤상민 2026-12-14).
//
//  사양(엣지 표)
//   L1 ★ 로그인돼 있고 내 것만 지울 수 있을 때만 단추가 선다
//   L2 ★ 로그인돼 있지 않은 칸(false) · 모르는 칸(null · 칸 없음) · 서버 공용 계정(canLogout=false) · 빈 값에는 단추가 없다
//   L3 ★ 확인 창 — 멈추는 것(새 세션 · 자료 가져오기 · 자료 정리)과 남는 것(내 로그인 정보만 지운다 · 다시 로그인하면 이어진다)을 말한다
//   L4 지금 도는 내 세션이 있으면 그 수와 «바로 끊기지 않을 수 있다» 를 말한다 · 없으면 그 줄이 없다
//   L5 ★ 배선 — AI 계정 칸(me-ai aiAccountParts)이 이 잣대로 단추를 세우고 · 확인 창(confirmDialog)을 거치고 · 끝나면 칸을 다시 그린다(reload)
//   L6 ★ 배선 — 가져오기의 AI 계정 화면이 그 칸 부품(myAiAccountsGrid)을 쓰고, 로그아웃 뒤 제 AI 줄도 다시 읽는다
//   L7 서버 문은 그대로다 — POST /api/ui/me/ai-accounts/logout {harness}
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
const eq = (got, want, what) => { assert.deepEqual(got, want, what); pass++; };
const ok = (cond, what) => { assert.ok(cond, what); pass++; };
const V = await import(join(root, "public/app/lib/ai-account-view.js"));
const code = (s) => s.split("\n").filter((l) => { const t = l.trim(); return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*"); }).join("\n");

const acct = (o) => ({ key: "claude", label: "Claude Code", ...o });
// L1
eq(V.showAiLogout(acct({ loggedIn: true, canLogout: true })), true, "★ L1 로그인된 내 계정인데 [로그아웃] 이 없다");
// L2
for (const [what, a] of [
  ["로그인 전", acct({ loggedIn: false, canLogout: false })],
  ["로그인 전인데 canLogout 이 참으로 온 응답", acct({ loggedIn: false, canLogout: true })],
  ["모름(null)", acct({ loggedIn: null, canLogout: false })],
  ["모름인데 canLogout 참", acct({ loggedIn: null, canLogout: true })],
  ["서버 공용 계정", acct({ loggedIn: true, canLogout: false, scope: "shared" })],
  ["canLogout 칸이 없는 응답", acct({ loggedIn: true })],
  ["loggedIn 칸이 없는 응답", acct({ canLogout: true })],
]) eq(V.showAiLogout(a), false, `★ L2 ${what} — 단추를 세우면 안 된다`);
eq([V.showAiLogout(null), V.showAiLogout(undefined)], [false, false], "L2 빈 값");
// L3
const c = V.aiLogoutConfirm(acct({}), 0);
eq(c.title, "Claude Code 에서 로그아웃할까요?", "L3 제목");
ok(/새 AI 세션을 열 수 없고/.test(c.message) && /자료 가져오기/.test(c.message) && /자료 정리/.test(c.message) && /멈춥니다/.test(c.message), `★ L3 멈추는 것 — ${c.message}`);
ok(/내 로그인 정보만 지웁니다/.test(c.note) && /다시 로그인하면 계속 쓸 수 있습니다/.test(c.note), `★ L3 남는 것 — ${c.note}`);
eq(c.confirmText, "로그아웃", "L3 단추 글");
// L4
ok(!/세션 0개/.test(c.note) && !/끊기지 않을/.test(c.note), "L4 도는 세션이 없으면 그 줄이 없다");
const live = V.aiLogoutConfirm(acct({ label: "Codex" }), 2);
ok(/내 세션 2개는 바로 끊기지 않을 수 있습니다/.test(live.note) && /Codex 에서/.test(live.title), `L4 도는 세션 — ${live.note}`);
ok(!/undefined|null/.test(JSON.stringify([c, live])), "L4 빈 값 자국이 없다");

// L5 · L6 · L7 — 배선(소스를 읽는다: 잣대만 있고 화면이 안 쓰면 «있다» 가 아니다)
const ME = readFileSync(join(root, "web/me-ai.ts"), "utf8");
const HUB = readFileSync(join(root, "apps/builtin/connect/ui/app.ts"), "utf8");
const ROUTES = readFileSync(join(root, "src/terminal/routes.ts"), "utf8");
ok(ME.length > 2000 && HUB.length > 5000 && ROUTES.length > 5000, "W0 소스를 실제로 읽었다");
const parts = ME.slice(ME.indexOf("function aiAccountParts("), ME.indexOf("function aiAccountRow("));
ok(parts.length > 500, "W0 칸 부품을 찾았다");
const pc = code(parts);
ok(/showAiLogout\(a\) \? el\('button', \{[^}]*text: '로그아웃', onclick: logout \}\) : null/.test(pc), "★ L5 단추를 잣대(showAiLogout)로 세운다");
ok(!/a\.canLogout \?/.test(pc), "L5 잣대를 거치지 않고 서버 칸만 보고 세우는 옛 자리가 남지 않았다");
const fn = pc.slice(pc.indexOf("const logout ="), pc.indexOf("const sub ="));
ok(fn.length > 100, "W0 로그아웃 함수를 찾았다");
ok(/await confirmDialog\(\{ \.\.\.aiLogoutConfirm\(a, live\.length\), danger: true \}\)/.test(fn), "★ L5 확인 창을 거친다(화면의 확인 창 · 잣대의 글)");
ok(!/[^.\w]confirm\(/.test(fn), "L5 브라우저 기본 확인 창을 쓰지 않는다");
ok(fn.indexOf("confirmDialog") < fn.indexOf("/api/ui/me/ai-accounts/logout"), "★ L5 확인하기 전에 서버를 부르지 않는다");
ok(/method: 'POST', body: JSON\.stringify\(\{ harness: a\.key \}\)/.test(fn), "L7 서버 문에 그 AI 키를 보낸다");
ok(/void reload\(\);/.test(fn), "★ L5 끝나면 칸을 다시 그린다");
ok(fn.indexOf("ev.currentTarget") < fn.indexOf("confirmDialog"), "L5 단추는 확인 창을 기다리기 전에 잡아 둔다(기다린 뒤에는 비어 있다)");
const hc = code(HUB);
ok(/myAiAccountsGrid\(\{ onLogout: \(\) => \{ if \(aiList\) void aiList\.reload\(\); else void reloadTiles\(\); \},/.test(hc), "★ L6 가져오기의 AI 계정 화면이 그 칸 부품을 쓰고, 로그아웃 뒤 제 AI 줄을 다시 읽는다");
ok(/opts\.onLogout\?\.\(\)/.test(pc) && /aiAccountParts\(a, mine, load, \{ grid: true, onLogout: gridOpts\.onLogout, onFlow: gridOpts\.onFlow \}\)/.test(code(ME)), "L6 표가 그 알림을 칸 부품에 넘긴다");
ok(/app\.post\("\/api\/ui\/me\/ai-accounts\/logout"/.test(ROUTES), "L7 서버 문이 있다");

console.log(`ai-account-view.test: ${pass} ok`);
