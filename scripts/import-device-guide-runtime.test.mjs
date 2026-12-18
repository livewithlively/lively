#!/usr/bin/env node
// #6583 새 기기 가져오기 안내 — 실제 브라우저에서 가져오기(web/v2/connect-hub.ts)를 세워 눌러 본다.
//
//  이미 가입한 계정으로 새 컴퓨터에 앱을 깔고 준비 영상을 마치면 가져오기로 온다(setup-film.ts 가 «새 기기 안내 남음» 표식을 적는다).
//  거기서 처음 설정 띠와 같은 자리 · 같은 모양으로 두 칸(이 컴퓨터 AI 연결 · 파일 올리기)을 안내한다. 쓰던 앱 칸은 없다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//   N0 표식이 없으면 평소 가져오기 그대로(띠 없음)
//   N1 ★ 표식 + 앱(drive) · 중앙 컴퓨터만 로그인 — 두 칸 띠 · AI 칸 미완료 · [나중에 할게요](보조) · AI 말풍선 · 이 컴퓨터가 골라져 있다 · 셸 잠금 없음
//   N2 ★ 이 컴퓨터에서 로그인되면 — 띠 «AI가 준비됐어요» · [홈으로](주) · 말풍선이 파일 칸으로
//   N3 ★ 파일을 올리면 — «준비가 끝났어요» · 파일 걸음은 [다음] 을 눌러야 끝난다
//   N4 ★ [홈으로] — 표식을 지우고 '#/' · 처음 설정 마침 요청(POST /api/ui/me/welcome · liv-profile) 0 · 축하 창 0
//   N5 ★ [나중에 할게요] — 확인 창([계속하기] 강조 · 기본 초점) · [계속하기] 면 그대로 · [끝내기] 면 표식을 지우고 '#/'
//   N6 웹(drive 없음) — 표식이 있어도 띠가 서지 않는다
//   N7 ★ 처음 설정 중인 계정 — 표식이 있어도 종전 3칸 띠 그대로(회귀 금지)
//   N8 떠날 때(화면을 내림 · 앱을 끄거나 새로고침 pagehide) — 이 컴퓨터 AI 가 연결돼 있으면(Claude 로그인 · ChatGPT 는 깔렸지만 로그인 전) 표식을 지우고, 아니면 남긴다
//   N9 이 컴퓨터를 모른다(옛 앱 · 기기 목록에 없음) — 미완료로 보이되 띠와 단추는 선다
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
//  변이 시험(IMPORT_GUIDE_MUTANT=<디렉터리>) — 그 디렉터리에 있는 파일만 원본 대신 묶는다(원본은 건드리지 않는다).
const mutant = process.env.IMPORT_GUIDE_MUTANT;
const plugins = mutant ? [{ name: "mutant", setup(b) { b.onLoad({ filter: /\.(ts|js)$/ }, (a) => {
  const p = path.join(mutant, path.relative(ROOT, a.path));
  return existsSync(p) ? { contents: readFileSync(p, "utf8"), loader: "ts" } : undefined;
}); } }] : [];
//  고치기 전 나무에는 표식 모듈이 없다 — 묶기에서 죽지 않고 행마다 빨갛게 떨어지게 빈 것으로 둔다.
const guideModule = existsSync(path.join(ROOT, "web/v2/new-device-guide.ts"));
const bundle = (await build({
  stdin: { contents: (guideModule ? "import * as G from './web/v2/new-device-guide.ts';" : "const G = {};")
    + " import * as H from './web/v2/connect-hub.ts'; import { state } from './web/core.ts';"
    + " export const renderConnectHub = H.renderConnectHub, resetHubRun = H.resetHubRun, resetHubUpload = H.resetHubUpload; export { state, G };", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "HUB", write: false, platform: "browser", target: "es2020", logLevel: "silent", plugins,
})).outputFiles[0].text;
const CSS = ["01-base.css", "03-components.css", "34-service-logins.css", "41-onboarding.css", "57-connect-hub.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const calls = [];
  window.XMLHttpRequest = class {
    open(m, u) { this.m = m; this.u = String(u); }
    setRequestHeader() {}
    send() { setTimeout(() => { this.status = 200; this.responseText = "{}"; this.onload && this.onload(); }, 30); }
  };
  const base = () => ({ central: true, local: { claude: false, codex: false }, devices: undefined });
  let srv = base();
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method && init.method !== "GET");
    calls.push({ p, post });
    if (p === "/api/ui/me/ai-accounts") return J({
      accounts: [{ key: "claude", label: "Claude Code", installed: true, loggedIn: srv.central }, { key: "codex", label: "Codex", installed: true, loggedIn: false }],
      devices: srv.devices !== undefined ? srv.devices : [{ id: "new-mac", name: "iMac", online: true, harnesses: ["claude", "codex"], logins: { ...srv.local } }],
    });
    if (p === "/api/ui/org/connect-status") return J({ prereq: { vault_ready: true, callback_url: null }, can_collect: true, gateway_url: null,
      apps: [{ app: "slack", label: "슬랙", app_ready: true, routes: [{ kind: "app", state: "connect" }], recommended: 0, blocked_before: [] }] });
    if (p === "/api/ui/me/welcome") return J(post ? { ok: true } : { done: false, progress: null });
    if (p === "/api/ui/me/headless") return J({ needed: false, harnesses: [] });
    if (p === "/api/ui/repos") return J({ repos: [] });
    if (p === "/api/ui/org/db-sources") return J({ sources: [], envSources: [] });
    if (p === "/api/ui/terminal/browse") return J({ root: "personal", path: u.searchParams.get("path") || "", items: [] });
    if (p === "/api/ui/collect/units") return J({ units: [] });
    return J({ ok: true });
  };
  localStorage.setItem("lively_ui_token", "t");
  const HUB = (new Function(document.getElementById("src").textContent + "\n;return HUB;"))();
  const GUIDE = "lively_v2_new_device_guide";
  const guideKeys = () => Object.keys(localStorage).filter((k) => k.startsWith(GUIDE));
  const marked = () => guideKeys().length > 0;
  const mark = () => { if (HUB.G.markNewDeviceGuide) HUB.G.markNewDeviceGuide(); else localStorage.setItem(GUIDE, "1"); };
  const unmark = () => guideKeys().forEach((k) => localStorage.removeItem(k));
  //  데스크톱 다리 — 이 컴퓨터(new-mac)에 Claude 가 깔려 있다. onChange 로 «상태가 바뀌었다» 를 알린다(가져오기가 기기 목록을 다시 읽는다).
  const changes = new Set();
  const desk = (node, codex) => ({ computer: {
    state: async () => ({ appVersion: "t", cli: { found: true }, setup: { done: true }, tools: [{ id: "claude", detected: true, installed: true }, { id: "codex", detected: !!codex, installed: !!codex }],
      node: { id: node === undefined ? "new-mac" : node, running: true, connected: true }, gatewayUrl: location.origin }),
    onChange: (f) => { changes.add(f); return () => changes.delete(f); }, onProgress: () => () => {},
    aiPcLogin: () => new Promise(() => {}), aiTool: () => new Promise(() => {}),
  } });
  const changed = async () => { changes.forEach((f) => f({})); await sleep(400); };
  const mkDrive = () => ({ start: async () => ({ ai: true, sessionId: "box-1" }), session: () => ({ destroy() {} }), browser: () => ({ destroy() {} }), exists: () => undefined, busy: () => null });
  let cur = null, host = null, log = null;
  const mount = async (mode, o) => {
    o = o || {};
    if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } } if (host) host.remove();
    HUB.resetHubRun?.(); HUB.resetHubUpload?.();
    if (o.first) localStorage.removeItem("lively_ob_done"); else localStorage.setItem("lively_ob_done", "1");
    HUB.state.me = { email: "me@example.test", display_name: "김하나", first_run: !!o.first, welcome_pending: !!o.first, scopes: ["read", "write"], workspace: { kind: "team" } };
    window.livelyDesktop = o.web ? undefined : desk(o.node, o.codex);
    location.hash = mode === "onboarding" ? "#/welcome" : "#/connect/_ai"; await sleep(10);
    host = document.createElement("div"); document.getElementById("root").append(host);
    log = { done: 0, firstRun: 0 };
    cur = HUB.renderConnectHub(host, { mode, pane: mode === "onboarding" ? null : "_ai", take: null, drive: o.web ? null : mkDrive(), login: null,
      onDone: () => { log.done++; }, onFirstRun: () => { log.firstRun++; } });
    for (let i = 0; i < 50; i++) { const l = host.querySelector(".cnh-loading"); if (l && l.hidden) break; await sleep(20); }
    await sleep(500);
  };
  const q = (s) => host.querySelector(s);
  const qa = (s) => Array.from(host.querySelectorAll(s));
  const vis = (s) => { const n = typeof s === "string" ? q(s) : s; return !!n && !n.hidden && n.getClientRects().length > 0; };
  const band = () => (vis(".cnh-welcome") ? {
    t: q(".cnh-w-t").textContent, s: q(".cnh-w-s").textContent,
    checks: qa(".cnh-ck").map((c) => [c.childNodes[1]?.textContent || "", c.dataset.state || "", !!c.querySelector(".cnh-ck-opt")]),
    btn: q(".cnh-w-btn").textContent, kind: q(".cnh-w-btn").dataset.kind, primary: q(".cnh-w-btn").classList.contains("btn-primary"),
  } : null);
  const coach = () => (vis(".cnh-coach") ? q(".cnh-coach-t").textContent : null);
  const lit = () => qa(".cnh-lit").map((n) => n.dataset.sec);
  const selected = () => q('.cnh-device[aria-selected="true"]')?.dataset.deviceId ?? null;
  const posts = (p) => calls.filter((c) => c.post && c.p === p).length;
  const confirmBox = () => document.querySelector(".ov-confirm-back:not(.closing) .ov-confirm");
  const step = async (k, fn) => { try { R[k] = await fn(); } catch (e) { R[k] = { threw: String((e && e.stack) || e).slice(0, 400) }; } };
  const addFile = async (name) => {
    (q('.cnh-more:not([hidden]) [data-up="files"]') || q('[data-up="files"]')).click();
    const inp = document.body.querySelector(':scope > input[type="file"]');
    const dt = new DataTransfer(); dt.items.add(new File(["x"], name, { type: "text/plain" }));
    inp.files = dt.files; inp.dispatchEvent(new Event("change"));
    await sleep(400);
  };

  await step("n0", async () => { srv = base(); unmark(); await mount("normal"); return { band: band(), coach: coach() }; });
  await step("n1", async () => {
    srv = base(); unmark(); mark(); await mount("normal");
    return { band: band(), coach: coach(), lit: lit(), selected: selected(), firstRun: cur.firstRun(), onFirstRun: log.firstRun, marked: marked(), hash: location.hash };
  });
  await step("n2", async () => {
    srv.local.claude = true; await changed();
    return { band: band(), coach: coach(), lit: lit() };
  });
  await step("n3", async () => {
    await addFile("a.txt");
    const one = { band: band(), coach: coach(), next: vis('[data-up="next"]') };
    q('[data-up="next"]')?.click(); await sleep(150);
    return { one, after: { coach: coach(), lit: lit() } };
  });
  await step("n4", async () => {
    const before = { welcome: posts("/api/ui/me/welcome"), profile: posts("/api/ui/me/liv-profile") };
    q(".cnh-w-btn").click(); await sleep(300);
    return { hash: location.hash, marked: marked(), welcome: posts("/api/ui/me/welcome") - before.welcome, profile: posts("/api/ui/me/liv-profile") - before.profile,
      celeb: !!document.querySelector(".cnh-celeb"), done: log.done, firstRun: log.firstRun };
  });
  await step("n5", async () => {
    srv = base(); unmark(); mark(); await mount("normal");
    const before = band();
    q(".cnh-w-btn").click(); await sleep(150);
    const box = confirmBox();
    const dialog = box ? { t: box.querySelector("h3").textContent, lines: Array.from(box.querySelectorAll(".ov-confirm-line")).map((n) => n.textContent),
      btns: Array.from(box.querySelectorAll("button")).map((b) => [b.textContent, b.classList.contains("btn-primary")]), focus: document.activeElement?.textContent } : null;
    Array.from(box?.querySelectorAll("button") || []).find((b) => b.textContent === "계속하기")?.click(); await sleep(300);
    const kept = { hash: location.hash, marked: marked(), band: !!band() };
    q(".cnh-w-btn").click(); await sleep(150);
    Array.from(confirmBox()?.querySelectorAll("button") || []).find((b) => b.textContent === "끝내기")?.click(); await sleep(300);
    return { before, dialog, kept, hash: location.hash, marked: marked(), welcome: posts("/api/ui/me/welcome"), celeb: !!document.querySelector(".cnh-celeb") };
  });
  await step("n6", async () => { srv = base(); unmark(); mark(); await mount("normal", { web: true }); return { band: band(), coach: coach(), marked: marked() }; });
  await step("n7", async () => {
    srv = base(); srv.central = false; unmark(); mark(); await mount("onboarding", { first: true });
    return { band: band(), coach: coach(), firstRun: cur.firstRun() };
  });
  await step("n8", async () => {
    //  Codex(ChatGPT)도 깔렸지만 로그인 전 — Claude 하나만 로그인돼도 이 컴퓨터 AI 는 연결됐다.
    srv = base(); srv.local.claude = true; unmark(); mark(); await mount("normal", { codex: true });
    const shown = band(); cur.destroy(); cur = null;
    const gone = marked();
    srv = base(); unmark(); mark(); await mount("normal"); cur.destroy(); cur = null;
    const keptWhenOff = marked();
    //  앱을 끄거나 새로고침하면 destroy 없이 pagehide 만 온다 — 같은 규칙으로 지운다.
    srv = base(); srv.local.claude = true; unmark(); mark(); await mount("normal");
    window.dispatchEvent(new Event("pagehide"));
    const clearedOnPagehide = !marked();
    cur.destroy(); cur = null;   // 다음 장면이 적는 표식을 이 화면이 내려가며 지우지 않게
    return { shown, clearedWhenOn: !gone, keptWhenOff, clearedOnPagehide };
  });
  await step("n9", async () => {
    srv = base(); srv.devices = []; unmark(); mark(); await mount("normal", { node: null });
    return { band: band(), coach: coach() };
  });
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "import-device-guide-", virtualTimeBudget: 600000, timeoutMs: 120000, args: ["--window-size=1280,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 6).join("\n     ")}`); } };
const got = (k) => { const v = R[k]; assert.ok(v, `${k} — 그 장면까지 못 갔다`); assert.ok(!v.threw, `${k} — 화면이 그 모양이 아니다: ${v.threw}`); return v; };
const NEW = ["이 컴퓨터에서 쓸 준비를 해 주세요", "이 컴퓨터의 AI를 연결하고 필요한 파일을 올려 주세요. 쓰던 앱 연결은 컴퓨터마다 다시 하지 않아도 돼요."];
const AI = ["이 컴퓨터의 AI가 준비됐어요", "파일을 올리면 그 자료까지 AI가 알아요. 지금 하지 않아도 돼요."];
const ALL = ["이 컴퓨터 준비가 끝났어요", "필요하면 언제든 왼쪽 가져오기에서 다시 할 수 있어요."];
const AI_COACH = "이 컴퓨터에서 쓸 AI를 연결해 주세요";

t("N0 표식이 없으면 평소 가져오기 그대로 — 띠도 말풍선도 없다", () => { const r = got("n0"); assert.deepEqual([r.band, r.coach], [null, null]); });
t("N1 ★ 표식 + 앱 · 중앙만 로그인 — 두 칸 띠 · 이 컴퓨터 AI 미완료 · [나중에 할게요](보조) · AI 말풍선 · 이 컴퓨터 선택 · 셸 잠금 없음", () => {
  const r = got("n1");
  assert.ok(r.band, "★ 새 기기 안내 띠가 서지 않았다");
  assert.deepEqual([r.band.t, r.band.s], NEW);
  assert.deepEqual(r.band.checks, [["이 컴퓨터 AI 연결", "cur", false], ["파일 올리기", "", true]], "★ 칸이 두 개가 아니거나, 중앙 로그인을 이 컴퓨터 로그인으로 셌다");
  assert.deepEqual([r.band.btn, r.band.kind, r.band.primary], ["나중에 할게요", "later", false]);
  assert.equal(r.coach, AI_COACH, "★ AI 말풍선이 없다(중앙 로그인으로 걸음을 건너뛰었을 수 있다)");
  assert.deepEqual(r.lit, ["ai"]);
  assert.equal(r.selected, "@this", "이 컴퓨터가 골라져 있지 않다");
  assert.deepEqual([r.firstRun, r.onFirstRun], [false, 0], "★ 셸 잠금(처음 설정)이 걸렸다");
  assert.equal(r.hash, "#/connect/_ai");
});
t("N2 ★ 이 컴퓨터에서 로그인되면 — «AI가 준비됐어요» · [홈으로](주) · 말풍선이 파일 칸으로", () => {
  const r = got("n2");
  assert.ok(r.band, "띠가 사라졌다");
  assert.deepEqual([r.band.t, r.band.s], AI);
  assert.deepEqual(r.band.checks.map((c) => c[1]), ["done", "cur"]);
  assert.deepEqual([r.band.btn, r.band.kind, r.band.primary], ["홈으로", "home", true]);
  assert.equal(r.coach, "내 파일을 올려 두세요");
  assert.deepEqual(r.lit, ["files"]);
});
t("N3 ★ 파일을 올리면 «준비가 끝났어요» · [다음] 을 눌러야 따라하기가 끝난다", () => {
  const r = got("n3");
  assert.ok(r.one.band, "띠가 사라졌다");
  assert.deepEqual([r.one.band.t, r.one.band.s], ALL);
  assert.deepEqual(r.one.band.checks.map((c) => c[1]), ["done", "done"]);
  assert.deepEqual([r.one.band.btn, r.one.band.primary], ["홈으로", true]);
  assert.deepEqual([r.one.coach, r.one.next], ["더 올리거나 다음을 누르세요", true]);
  assert.deepEqual([r.after.coach, r.after.lit], [null, []]);
});
t("N4 ★ [홈으로] — 표식을 지우고 '#/' · 처음 설정 마침 요청 0 · 축하 창 0", () => {
  const r = got("n4");
  assert.equal(r.hash, "#/");
  assert.equal(r.marked, false, "표식이 남았다");
  assert.deepEqual([r.welcome, r.profile, r.celeb, r.done, r.firstRun], [0, 0, false, 0, 0], "★ 계정의 처음 설정을 끝냈다(markSetupDone · 축하 창 · onDone)");
});
t("N5 ★ [나중에 할게요] — 확인 창 · [계속하기] 면 그대로 · [끝내기] 면 표식을 지우고 '#/'", () => {
  const r = got("n5");
  assert.equal(r.before?.btn, "나중에 할게요");
  assert.deepEqual(r.dialog, { t: "이 컴퓨터 설정을 여기서 끝낼까요?",
    lines: ["이 컴퓨터의 AI가 아직 연결되지 않았어요.", "AI 연결과 파일 올리기는 나중에도 왼쪽 가져오기에서 똑같이 할 수 있어요."],
    btns: [["계속하기", true], ["끝내기", false]], focus: "계속하기" });
  assert.deepEqual(r.kept, { hash: "#/connect/_ai", marked: true, band: true });
  assert.deepEqual([r.hash, r.marked, r.welcome, r.celeb], ["#/", false, 0, false]);
});
t("N6 웹(drive 없음) — 표식이 있어도 띠가 서지 않는다", () => { const r = got("n6"); assert.deepEqual([r.band, r.coach], [null, null]); });
t("N7 ★ 처음 설정 중인 계정 — 종전 3칸 띠 그대로", () => {
  const r = got("n7");
  assert.ok(r.band);
  assert.deepEqual(r.band.checks.map((c) => c[0]), ["AI 연결", "파일 올리기", "쓰던 앱 연결"]);
  assert.equal(r.band.t, "처음 오셨군요");
  assert.equal(r.coach, "AI 계정부터 연결하세요");
  assert.equal(r.firstRun, true);
});
t("N8 떠날 때 — 이 컴퓨터 AI 가 연결돼 있으면 표식을 지우고 아니면 남긴다", () => {
  const r = got("n8");
  //  같은 페이지에서 앞 장면(N3)이 올린 파일이 남아 있어 제목은 «준비가 끝났어요» 일 수 있다 — 여기서는 이 컴퓨터 AI 칸만 본다.
  assert.deepEqual(r.shown && [r.shown.checks[0][1], r.shown.kind], ["done", "home"]);
  assert.deepEqual([r.clearedWhenOn, r.keptWhenOff, r.clearedOnPagehide], [true, true, true]);
});
t("N9 이 컴퓨터를 모른다 — 미완료로 보이되 띠와 단추는 선다", () => {
  const r = got("n9");
  assert.ok(r.band);
  assert.deepEqual([r.band.t, r.band.checks[0][1], r.band.btn], [NEW[0], "cur", "나중에 할게요"]);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
