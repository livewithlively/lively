#!/usr/bin/env node
// #6256 곁칸 상태 기기 간 공유 — 셸(mountPanes) + 맞추기(pane-sync) + 실시간 사건(live-sync)을 실제 크롬에 세워 본다.
//
//  요청(상민님 2026-12-15): «세션 곁칸에 열린 앱들이랑 그 앱 안에서 열린 탭들(웹 앱 안에 열린 탭들 등)이 공유가 안 돼서
//   내 맥미니에서 열었던 게 맥북에는 안 보이고 그럼»
//  규칙 값은 pane-sync-merge.test.mjs(순수) · src/v6/pane-state.test.ts(서버 자)가 본다. 여기는 **배선**이 이어졌나를 본다 —
//   서버에서 받은 것이 곁칸 화면(탭 · 켜진 탭 · 웹 칸 주소)에 실제로 서고, 이 창에서 한 것이 서버로 가고, 받은 것을 되받아 보내지 않는가.
//  가짜는 넷: fetch(곁칸 상태 · 알림 스트림 · 프로젝트) · ResizeObserver · IntersectionObserver. 셸 · 부품 · 맞추기 · 스트림 파서는 제품 그대로.
//
//  엣지 표(행마다 단언 하나 이상):
//   S1 ★처음 맞추는 기기가 다른 기기의 판을 받는다 — 서버에만 있는 웹 탭(web#2)이 곁칸에 서고, 같은 세션에서 켜 둔 탭(web#2)이 켜지고, 그 주소가 실린다
//   S1c ★처음 맞출 땐 합친다 — 이 기기에만 열어 둔 탭(타임라인)도 남고, 합친 배치가 서버로 간다(다른 기기에도 선다)
//   S1b 서버로 가는 배치에는 탭 목록(main · side · bottom · pin)만 실린다 — 켜진 탭 · 접힘은 안 실린다
//   S2 이 창에서 탭을 고르면 서버로 간다(켜 둔 탭 · 같은 창의 표식)
//   S3 ★다른 창이 저장했다는 사건(스트림 «pane»)이 오면 새 탭(web#3)이 바로 선다 — 떠 있는 웹 칸의 주소는 그대로(사람이 안 보는 창의 페이지를 옮기지 않는다)
//   S3b ★사람이 이 창을 누르면 그때 떠 있는 웹 칸이 다른 창의 주소로 간다
//   S4 창이 다시 보이면 다시 묻는다 — 다른 창에서 닫은 탭은 걷히고 그 부품(iframe)도 내려간다
//   S5 ★서버에서 온 javascript: 주소는 이 기기 저장소에도 웹 칸에도 안 실린다
//   S6 ★받은 것을 되받아 보내지 않는다 — S3 · S4 · S5 동안(사람 조작은 누르기 한 번) 서버로 간 저장이 없다
//   S7 제 사건(같은 창 표식)은 다시 묻지 않는다
//   S8 ★같은 브라우저의 다른 창이 고쳐 보낸 값(storage 사건)은 이 창의 기준판도 그 값 — 뒤에 다른 기기가 더 새 값을 보내면 받고, 옛 값을 다시 올리지 않는다
//   E1 페이지 오류 없음
//  fail-first(2026-12-15, 제품 코드 돌연변이 다섯 — 전부 빨강 확인 후 되돌림):
//   셸이 받은 배치를 안 읽음(adoptSynced 의 `lay = next` 제거) → S1 · S3 · S4 / 내용을 늘 바로 얹음(announce 에 늘 true) → S3
//   제 사건도 다시 물음(origin 거르기 제거) → S7 / 웹 주소 자를 뺌(web 어댑터가 아무 글자나 받음) → S5 / 사라진 탭의 부품을 안 걷음 → S4
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 곁칸 맞추기 런타임 검증 미실행"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "40-v2.css", "42-v2-dock.css", "42-v2-panes.css", "45-v2-side-swap.css"]
  .map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: {
    contents: "export { mountPanes } from './web/v2/panes.ts'; export { startPaneSync } from './web/v2/pane-sync.ts'; export { startLiveSync } from './web/v2/live-sync.ts';",
    resolveDir: ROOT, loader: "ts",
  },
  bundle: true, format: "iife", globalName: "PN", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const SID = "box-s1";
  const A1 = "https://a.example/1", A2 = "https://a.example/2", B2 = "https://b.example/2", C3 = "https://c.example/3";
  const LAY = (side) => ({ main: ["sessions"], side, bottom: [], pin: [] });

  // ── 가짜 서버 — 곁칸 상태(항목 단위 저장) · 알림 스트림 ──
  const SERVER = {
    layout: { "p:7": LAY(["console", "tasks", "files", "knowledge", "web", "web#2"]) },
    web: { [SID]: A1, [SID + "#2"]: B2 },
    act: { [SID]: { side: "web#2" } },
  };
  const posts = [];
  let sseCtl = null;
  const pushSse = (ev) => sseCtl && sseCtl.enqueue(new TextEncoder().encode(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`));
  let gets = 0;
  window.fetch = async (url, init) => {
    const u = new URL(url, "http://x/");
    const method = (init && init.method) || "GET";
    if (u.pathname === "/api/ui/v6/pane-state") {
      if (method === "GET") { gets++; return J({ entries: clone(SERVER), saved: true }); }
      const b = JSON.parse(init.body || "{}");
      posts.push(b);
      for (const [s, m] of Object.entries(b.set || {})) for (const [k, v] of Object.entries(m)) (SERVER[s] ??= {})[k] = v;
      for (const [s, ks] of Object.entries(b.del || {})) for (const k of ks) if (SERVER[s]) delete SERVER[s][k];
      return J({ ok: true, rev: Date.now(), set: 1, deleted: 0, pruned: 0 });
    }
    if (u.pathname === "/api/ui/notify/stream") {
      return new Response(new ReadableStream({ start(c) { sseCtl = c; } }), { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (u.pathname === "/api/ui/apps") return J({ apps: [] });
    if (/^\/api\/ui\/terminal\/sessions\/[^/]+\/apps$/.test(u.pathname)) return J({ apps: [] });
    const mm = /\/projects\/(\d+)(\/.*)?$/.exec(u.pathname);
    if (mm && mm[2] === "/files") return J({ items: [] });
    if (mm && !mm[2]) return J({ project: { id: Number(mm[1]), name: "P", status_category: "started" } });
    return J({ error: "no" }, 404);
  };
  localStorage.setItem("lively_ui_token", "t");
  window.ResizeObserver = class { constructor(cb) { this.cb = cb; } observe() {} unobserve() {} disconnect() {} };
  window.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(e) { setTimeout(() => this.cb([{ target: e, isIntersecting: true }]), 0); } unobserve() {} disconnect() {} };

  // ── 이 기기(맥북)의 옛 사본 — 같은 프로젝트 · 같은 세션인데 웹 탭이 하나뿐이고 그 탭을 켜 두었다 · 이 기기에만 타임라인을 열어 두었다 ──
  localStorage.setItem("lively_panes_layout_v2", JSON.stringify({ p: { 7: { ...LAY(["console", "tasks", "files", "knowledge", "web", "timeline"]), act: { main: "sessions", side: "web", bottom: null }, sideOn: true, bottomOn: false } } }));
  localStorage.setItem("pn_web_url", JSON.stringify({ [SID]: A1 }));
  localStorage.setItem("pn_act_by_sess", JSON.stringify({ [SID]: { side: "web" } }));

  const host = document.createElement("div");
  host.id = "app"; host.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;display:flex;flex-direction:column";
  document.body.append(host);
  const PN = (new Function(document.getElementById("pfsrc").textContent + "\n;return PN;"))();
  const sess = [{ id: SID, label: "세션 1", projectId: 7, node: null, live: true, alive: true, owned: true, stateKey: "idle", stateLabel: "대기", lastSeen: Date.now(), raw: {} }];
  const handle = PN.mountPanes(host, { id: 7, detail: { project: { id: 7, name: "P" } }, data: () => ({ projects: [{ id: 7, name: "P" }], sessions: sess, loadedAt: Date.now() }),
    sessionId: SID, onOpenDrawer: () => {}, onCloseDrawer: () => {},
    mountSession: (h, sid) => { const n = document.createElement("div"); n.className = "fake-sess"; n.dataset.sid = sid; h.append(n); return { destroy() {} }; } });
  await sleep(300);
  const side = () => $('#app .pn-pane[data-zone="side"]');
  const tabs = () => $$(".pn-tabwrap", side()).map((w) => w.dataset.tab);
  const onTab = () => { const w = $(".pn-tabwrap.on", side()); return w ? w.dataset.tab : null; };
  const webParts = () => $$("iframe.pn-webframe", side()).length;
  //  부품마다(진단용) — 종류 · 숨김 · 실린 주소.
  const partsInfo = () => $$(".pn-part", side()).map((p) => ({ cls: p.className, hidden: p.hidden, src: p.querySelector("iframe") ? p.querySelector("iframe").getAttribute("src") : null }));
  //  보이는 웹 칸의 주소 — 웹 칸은 바깥 상자(원격 화면 자리) 안에 iframe 칸이 한 겹 더 있다. 숨김은 바깥 상자에 걸리므로 조상까지 본다.
  const shownSrc = () => { const f = $$("iframe.pn-webframe", side()).find((x) => !x.closest("[hidden]")); return f ? f.getAttribute("src") : null; };
  R.before = { tabs: tabs(), on: onTab(), src: shownSrc() };

  try {
    PN.startLiveSync(() => {});
    PN.startPaneSync();
    await sleep(1500);
    R.s1 = { tabs: tabs(), on: onTab(), src: shownSrc(), gets, posts: clone(posts), parts: partsInfo() };

    // S2 — 이 창에서 «웹» 탭을 고른다
    const webBtn = $('.pn-tabwrap[data-tab="web"] .pn-tab', side());
    webBtn && webBtn.click();
    await sleep(1500);
    R.s2 = { on: onTab(), src: shownSrc(), act: clone(SERVER.act), posts: posts.length, origin: posts.length ? posts[posts.length - 1].origin : null };

    // S3 — 다른 창(맥미니)이 웹 탭 하나를 더 열고, 지금 떠 있는 «웹» 탭의 주소를 바꿨다 → 사건
    const postsBefore = posts.length;
    SERVER.layout["p:7"] = LAY(["console", "tasks", "files", "knowledge", "web", "web#2", "web#3"]);
    SERVER.web[SID] = A2;
    SERVER.web[SID + "#3"] = C3;
    pushSse({ type: "pane", origin: "other-window", rev: 1, key: "pn:1", ts: Date.now() });
    await sleep(1200);
    R.s3 = { tabs: tabs(), on: onTab(), src: shownSrc(), stored: JSON.parse(localStorage.getItem("pn_web_url") || "{}")[SID] };
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await sleep(600);
    R.s3b = { src: shownSrc() };

    // S4 — 다른 창에서 web#2 · web#3 을 닫았다 → 이 창이 다시 보인다
    SERVER.layout["p:7"] = LAY(["console", "tasks", "files", "knowledge", "web"]);
    delete SERVER.web[SID + "#2"]; delete SERVER.web[SID + "#3"];
    const partsBefore = webParts();
    document.dispatchEvent(new Event("visibilitychange"));
    await sleep(1200);
    R.s4 = { tabs: tabs(), on: onTab(), partsBefore, partsAfter: webParts(), src: shownSrc() };

    // S5 — 서버가 javascript: 주소를 준다(옛 판 · 손으로 고친 행 · 막히지 않은 쓰기)
    SERVER.web[SID] = "javascript:window.__pwned=1";
    document.dispatchEvent(new Event("visibilitychange"));
    await sleep(1200);
    R.s5 = { stored: JSON.parse(localStorage.getItem("pn_web_url") || "{}")[SID] || null, src: shownSrc(), pwned: !!window.__pwned };
    R.s6 = { postsBefore, postsAfter: posts.length, extra: clone(posts.slice(postsBefore)) };

    // S7 — 제 사건은 다시 묻지 않는다
    const g0 = gets;
    pushSse({ type: "pane", origin: posts.length ? posts[posts.length - 1].origin : "?", rev: 2, key: "pn:2", ts: Date.now() });
    await sleep(800);
    R.s7 = { g0, g1: gets, hadOrigin: posts.length > 0 };

    // S8 — 같은 브라우저의 다른 창이 web#5 를 X1 으로 고쳐 서버에 보냈다(storage 사건) → 그 뒤 다른 기기가 X2 로 고쳤다(스트림 사건)
    const X1 = "https://x.example/1", X2 = "https://x.example/2";
    const key5 = SID + "#5";
    const oldRaw = localStorage.getItem("pn_web_url");
    const nextRaw = JSON.stringify({ ...JSON.parse(oldRaw || "{}"), [key5]: X1 });
    localStorage.setItem("pn_web_url", nextRaw);
    SERVER.web[key5] = X1;
    window.dispatchEvent(new StorageEvent("storage", { key: "pn_web_url", oldValue: oldRaw, newValue: nextRaw, storageArea: localStorage }));
    await sleep(300);
    const p8 = posts.length;
    SERVER.web[key5] = X2;
    pushSse({ type: "pane", origin: "other-device", rev: 3, key: "pn:3", ts: Date.now() });
    await sleep(1500);
    R.s8 = { stored: JSON.parse(localStorage.getItem("pn_web_url") || "{}")[key5] || null, server: SERVER.web[key5], postsAfter: posts.length - p8, extra: clone(posts.slice(p8)) };
  } catch (e) { R.err = String(e && e.stack || e); }
  try { handle.destroy(); } catch (_) { /* noop */ }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="pfsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, copy: CSS, prefix: "pane-sync-", virtualTimeBudget: 60000, args: ["--window-size=1600,900"] });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const Js = (v) => JSON.stringify(v);
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — 실제 ${Js(got)}`); } };
const A1 = "https://a.example/1", A2 = "https://a.example/2", B2 = "https://b.example/2";

check(!R.fatal && !R.err, "장면이 던지지 않았다", R.fatal || R.err);
check(Js(R.before?.tabs) === Js(["console", "tasks", "files", "knowledge", "web", "timeline"]) && R.before?.on === "web" && R.before?.src === A1,
  "S0 (배선) 맞추기 전 — 이 기기의 옛 사본(웹 탭 하나 · 켜짐 · 주소 A1)으로 먼저 그린다", R.before);
const s1 = R.s1 || {};
check(s1.tabs?.includes("web#2") && s1.on === "web#2" && s1.src === B2 && s1.gets >= 1,
  "★S1 처음 맞추는 기기가 다른 기기의 판을 받는다 — web#2 가 서고 켜지고 그 주소(B2)가 실린다", s1);
const layPosted = (s1.posts || []).flatMap((p) => Object.values((p.set || {}).layout || {}));
check(s1.tabs?.includes("timeline") && s1.tabs?.includes("web#2") && layPosted.some((v) => (v.side || []).includes("timeline") && (v.side || []).includes("web#2")),
  "★S1c 처음 맞출 땐 합친다 — 이 기기에만 연 타임라인도 남고, 합친 배치(web#2 + 타임라인)가 서버로 간다", { tabs: s1.tabs, layPosted });
check(layPosted.every((v) => Object.keys(v).every((k) => ["main", "side", "bottom", "pin"].includes(k))),
  "S1b 서버로 가는 배치에는 탭 목록만(켜진 탭 · 접힘 없음)", layPosted);
const s2 = R.s2 || {};
check(s2.on === "web" && s2.src === A1 && s2.act?.["box-s1"]?.side === "web" && s2.posts >= 1 && typeof s2.origin === "string" && s2.origin.length > 0,
  "S2 이 창에서 탭을 고르면 서버로 간다(켜 둔 탭 · 창 표식)", s2);
const s3 = R.s3 || {};
check(s3.tabs?.includes("web#3") && s3.on === "web", "★S3 다른 창의 저장 사건 — 새 탭(web#3)이 바로 서고 켜진 탭은 그대로", s3);
check(s3.src === A1 && s3.stored === A2, "★S3 떠 있는 웹 칸은 사람이 돌아오기 전엔 옮기지 않는다(저장소는 새 주소 A2 · 화면은 A1)", s3);
check(R.s3b?.src === A2, "★S3b 사람이 이 창을 누르면 그때 다른 창의 주소(A2)로 간다", R.s3b);
const s4 = R.s4 || {};
check(!s4.tabs?.includes("web#2") && !s4.tabs?.includes("web#3") && s4.tabs?.includes("web") && s4.partsAfter < s4.partsBefore,
  "S4 창이 다시 보이면 다시 묻는다 — 다른 창에서 닫은 탭은 걷히고 그 부품(iframe)도 내려간다", s4);
const s5 = R.s5 || {};
check(!String(s5.stored || "").startsWith("javascript:") && !String(s5.src || "").startsWith("javascript:") && !s5.pwned,
  "★S5 서버에서 온 javascript: 주소는 저장소에도 웹 칸에도 안 실린다", s5);
const s6 = R.s6 || {};
check(s6.postsAfter === s6.postsBefore, "★S6 받은 것을 되받아 보내지 않는다(S3~S5 동안 서버로 간 저장 0)", s6);
const s7 = R.s7 || {};
check(s7.hadOrigin && s7.g1 === s7.g0, "S7 제 사건(같은 창 표식)은 다시 묻지 않는다", s7);
const s8 = R.s8 || {};
check(s8.stored === "https://x.example/2" && s8.server === "https://x.example/2" && s8.postsAfter === 0,
  "★S8 같은 브라우저의 다른 창이 보낸 값은 이 창이 «못 보낸 고침» 으로 착각하지 않는다 — 다른 기기의 더 새 값(X2)을 받고, 옛 값(X1)을 다시 올려 덮지 않는다", s8);
check(Array.isArray(R.pageErrors) && R.pageErrors.length === 0, "E1 페이지 오류 없음", R.pageErrors);

console.log(fail ? `\n${fail}건 실패 · ${pass}건 통과` : `\n${pass}건 통과`);
process.exit(fail ? 1 : 0);
