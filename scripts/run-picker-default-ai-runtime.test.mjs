// 새 세션 줄의 AI 칸이 **연결한 AI** 로 서나(#6015 후속) — 실제 run-picker · ai-connected 를 헤드리스 크롬에 세워 본다.
//
//  원준 2026-12-10 «나 클로드는 로그인한 적도 없는데 첫 세션 실행했는데 클로드로 실행됨». 종전 AI 칸은 고른 적이 없으면 claude 로 못 박혀 있었다.
//  이제: 고른 적 있으면 그 AI · 없으면 연결한 AI · 그것도 없으면 Claude(lib/run-default-ai.ts). 연결한 AI 는 /api/ui/me/ai-accounts 를 읽는다(ai-connected.ts).
//  엣지 표
//   P1 고른 적 없음 · ChatGPT 만 연결 · 중앙          → AI 칸 codex · [시키기] 값 codex
//   P2 고른 적 없음 · 연결 없음                        → claude
//   P3 Claude 를 골라 둠 · ChatGPT 만 연결             → claude · 연결 상태 요청 0건
//   P4 연결 상태 요청이 500                            → claude · 칸이 열려 있다
//   P5 연결 상태 답이 늦음                             → 답 전에는 값이 서지 않고 잠김 · 그때 누른 [시키기] 는 답 뒤 codex
//   P6 ChatGPT 연결 · Claude 만 띄우는 PC 를 고름      → claude · 중앙으로 바꾸면 codex
//   P7 ChatGPT 연결 · 사람이 Claude 를 고름            → Codex 만 띄우는 PC 에서는 codex · 중앙으로 돌아오면 claude · 기억에 claude
//   P8 고른 적 없음 · ChatGPT 연결 · 기억하는 칸       → 기억에 AI 가 안 생긴다
//   P9 연결 상태 요청이 끝내 안 옴                     → [시키기] 는 4초 뒤 claude 로 열린다
//   P10 칸 없이 여는 자리(runAi)                       → 고른 적 없으면 읽고 나서 codex · 고른 적 있으면 그 AI(요청 0건) · 연결 없으면 claude
//   P11 연결 없음(Claude) → ChatGPT 연결 → 3초 넘어 새 줄 → Claude 로 서지 않고 기다렸다가 codex
//   P12 ChatGPT 연결을 읽음 → 곧 새 줄                 → 기다림 없이 codex · 요청이 늘지 않는다
//   P13 연결 없음(Claude) → ChatGPT 연결 → AI 칸에 초점 둔 채 줄에 손이 닿음 → 초점 동안 그대로 · 칸을 떠나면 codex
//   E1 페이지 오류 없음
//  fail-first: 종전 run-picker(HEAD)는 P1 · P5 · P6 · P7 · P11 · P13 이 빨강(늘 claude · 컴퓨터가 못 띄우면 첫 후보에 눌러앉음).
//   나머지(P3 요청 0건 · P8 · P9 · P10 · P12)는 mutation 으로 본다 — PR 본문에 적는다.
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — AI 기본값 런타임 검증 미실행"); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: "export { createRunPicker } from './web/v2/run-picker.ts'; export { runAi } from './web/v2/ai-connected.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "RP", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const SRC = document.getElementById("rpsrc").textContent;
  const flags = (m) => [{ name: "--model", label: "모델", type: "select", choices: ["", m], default: m }];
  const CLAUDE = { key: "claude", label: "Claude Code", bin: "claude", provider: { id: "anthropic", label: "Anthropic" }, flags: flags("claude-x") };
  const CODEX = { key: "codex", label: "Codex", bin: "codex", provider: { id: "openai", label: "OpenAI" }, flags: flags("gpt-x") };
  const pc = (id, harnesses, logins) => ({ id, name: id, online: true, mine: true, harnesses, connectedAt: 1, sessions: 0, ...(logins ? { logins } : {}) });

  //  서버 — 장면마다 갈아 끼운다. acct.linked = 연결한 AI · mode: ok | 500 | never · delay = 답이 늦는 시간.
  let nodes = [];
  let nodeRefreshFails = false;
  let nodeHits = 0;   // 노드 축만 다시 읽은 요청 수(?only=nodes)
  let acct = { mode: "ok", linked: [], delay: 0 };
  let hits = 0;   // 연결 상태 요청 수(배선 — 이게 0 이면 화면이 서버에 묻지 않은 것이다)
  const J = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  window.fetch = async (url) => {
    const u = new URL(url, location.href);
    if (u.pathname.endsWith("/api/ui/terminal/config")) {
      if (u.searchParams.get("only") === "nodes") nodeHits++;
      if (nodeRefreshFails && u.searchParams.get("only") === "nodes") return new Response("{}", { status: 500, headers: { "content-type": "application/json" } });
      return J({ harnesses: [CLAUDE, CODEX], nodes, members: [] });
    }
    if (u.pathname.endsWith("/api/ui/me/ai-accounts")) {
      hits++;
      const a = acct;
      if (a.mode === "never") return new Promise(() => {});
      if (a.mode === "500") return new Response("{}", { status: 500, headers: { "content-type": "application/json" } });
      if (a.delay) await sleep(a.delay);
      return J({ accounts: ["claude", "codex"].map((k) => ({ key: k, label: k, loggedIn: a.linked.includes(k), installed: true })) });
    }
    return J({});
  };
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  //  IntersectionObserver — 이 헤드리스(가상 시간)에선 그리기 단계가 돌지 않아 알림이 오지 않는다(실측 #6324). 그래서 가짜로 둔다 —
  //   칸을 숨기거나 다시 보이게 할 때 시험이 브라우저 대신 알림을 낸다(ioNotify). 실제 브라우저는 display:none ↔ 보임 에서 이 알림을 낸다.
  const IOS = new Set();
  window.IntersectionObserver = class { constructor(cb) { this.cb = cb; this.els = []; IOS.add(this); } observe(e) { this.els.push(e); } unobserve() {} disconnect() { IOS.delete(this); } };
  const ioNotify = () => { for (const io of [...IOS]) if (io.els.length) io.cb(io.els.map((e) => ({ target: e })), io); };

  const PREF = "lively_term_create_prefs";
  const reset = (prefs) => {
    localStorage.clear();
    localStorage.setItem("lively_ui_token", "t");
    if (prefs) localStorage.setItem(PREF, JSON.stringify(prefs));
    hits = 0;
  };
  /** 기억에 남은 AI — 두 열쇠(사람별 · 옛 전역) 어디든. */
  const remembered = () => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k.indexOf(PREF) !== 0) continue;
      try { const h = JSON.parse(localStorage.getItem(k) || "{}").harness; if (h) return String(h); } catch (_) { /* 깨진 값 */ }
    }
    return "";
  };
  const fresh = () => (new Function(SRC + "\n;return RP;"))();   // 모듈 상태(카탈로그 · 연결 상태 기억)를 새로
  //  (#6237) 중앙 로그인 창 — 가져오기로 보내는 알림(lively:open-route)을 받아 적는다.
  const opened = [];
  window.addEventListener("message", (e) => { if (e.data && e.data.type === "lively:open-route") opened.push(String(e.data.href)); });
  /** [시키기] — 중앙 로그인 창이 뜨면 choice(cancel · login · alt)를 누른다. 창이 안 뜨면 그대로 답을 기다린다. */
  const send = async (m, choice) => {
    opened.length = 0;
    let done = false; let out;
    const pr = m.p.resolve().then((x) => { done = true; out = x; });
    let box = null;
    for (let i = 0; i < 300 && !done && !(box = document.querySelector(".cl-box")); i++) await sleep(20);
    const btns = box ? [...box.querySelectorAll(".ov-confirm-acts button")] : [];
    const dialog = box ? { title: (box.querySelector("h3") || {}).textContent || "", buttons: btns.map((b) => b.textContent) } : null;
    if (box) {
      const b = choice === "cancel" ? btns.find((x) => x.textContent === "취소") : box.querySelector('[data-act="' + choice + '"]');
      if (b) b.click();
    }
    await pr;
    await sleep(40);   // 열기 알림(postMessage)이 오는 틈
    return { out: out === undefined ? "UNSET" : out, dialog, opened: [...opened], left: !!document.querySelector(".cl-box") };
  };
  const mount = (RP, o) => {
    document.getElementById("host")?.remove();
    const host = document.createElement("div"); host.id = "host"; document.body.append(host);
    const p = RP.createRunPicker({ remember: !!(o && o.remember) });
    host.append(p.el);
    ioNotify();   // 붙은 칸에 상자가 생긴다 — 브라우저는 이때 관찰자에 알린다
    const prov = host.querySelector(".v2-run-prov");
    const see = () => ({ v: prov.value, locked: prov.disabled, opts: [...prov.options].map((x) => x.value) });
    const settle = async () => { for (let i = 0; i < 300 && prov.disabled; i++) await sleep(20); return see(); };
    const choose = async (cls, v) => { const s = host.querySelector(cls); s.value = v; s.dispatchEvent(new Event("change")); await sleep(30); };
    return { p, prov, see, settle, choose };
  };
  try {
    // P1
    reset(); nodes = []; acct = { mode: "ok", linked: ["codex"] };
    let m = mount(fresh());
    R.P1 = { shown: (await m.settle()).v, sent: (await m.p.resolve()).harness, hits };
    // P2 — (#6237) 연결한 AI 가 없고 켜 둔 PC 도 없다 → 중앙에서 Claude 로 열리려 하는데 중앙에 Claude 로그인이 없다 → 창(취소하면 보내지 않는다).
    reset(); acct = { mode: "ok", linked: [] };
    m = mount(fresh());
    { const shown = (await m.settle()).v; const r = await send(m, "cancel"); R.P2 = { shown, out: r.out, dialog: r.dialog, opened: r.opened, left: r.left, hits }; }
    // P3
    reset({ harness: "claude" }); acct = { mode: "ok", linked: ["codex"] };
    m = mount(fresh());
    { const shown = (await m.settle()).v; const r = await send(m, "cancel"); R.P3 = { shown, out: r.out, dialog: r.dialog, hits }; }
    //  ── C. 중앙 컴퓨터 로그인(#6237) ──
    //  C1 창에서 [중앙 컴퓨터에 로그인] → 보내지 않고, 가져오기의 그 자리(새 탭)로 보내는 알림 하나 — 돌아올 주소(지금 주소)를 싣는다.
    reset(); acct = { mode: "ok", linked: [] }; nodes = [];
    location.hash = "#/p/7";
    m = mount(fresh());
    { await m.settle(); const r = await send(m, "login"); R.C1 = { out: r.out, opened: r.opened, left: r.left }; }
    location.hash = "";
    //  C2 내 PC 에 Claude 가 로그인돼 있는데 사람이 «중앙 컴퓨터» 를 골랐다(중앙엔 로그인 없음) → 칸이 «(로그인 필요)» · 창에 [그 PC 에서 열기] → 누르면 그 PC 로.
    reset({ harness: "claude" }); acct = { mode: "ok", linked: [] }; nodes = [pc("mac", ["claude", "codex"], { claude: true, codex: false })];
    m = mount(fresh());
    { await m.settle(); await sleep(60); await m.choose(".v2-run-node", "central");
      const centralOpt = [...m.p.el.querySelectorAll(".v2-run-node option")].find((o) => o.value === "central");
      const r = await send(m, "alt");
      R.C2 = { label: centralOpt ? centralOpt.textContent : "", out: r.out, dialog: r.dialog }; }
    //  C3 «자동» — 내 PC 의 Claude 는 로그인 전 · 중앙엔 Claude 로그인 → 중앙으로 풀린다(창 없음). 칸은 그 PC 에 «(로그인 필요)».
    reset({ harness: "claude" }); acct = { mode: "ok", linked: ["claude"] }; nodes = [pc("mac", ["claude"], { claude: false })];
    m = mount(fresh());
    { await m.settle(); await sleep(60);
      const macOpt = [...m.p.el.querySelectorAll(".v2-run-node option")].find((o) => o.value === "mac");
      const autoOpt = [...m.p.el.querySelectorAll(".v2-run-node option")].find((o) => o.value === "");
      const r = await send(m, "cancel");
      R.C3 = { mac: macOpt ? macOpt.textContent : "", auto: autoOpt ? autoOpt.textContent : "", out: r.out, dialog: r.dialog }; }
    //  C4 «자동» — 내 PC 의 Claude 가 로그인돼 있다 → 그 PC(중앙 로그인과 무관 · 창 없음).
    reset({ harness: "claude" }); acct = { mode: "ok", linked: [] }; nodes = [pc("mac", ["claude"], { claude: true })];
    m = mount(fresh());
    { await m.settle(); await sleep(60); const r = await send(m, "cancel"); R.C4 = { out: r.out, dialog: r.dialog }; }
    //  C5 칸이 들고 있던 답은 «중앙 로그인 없음» 인데 그사이 다른 탭에서 로그인했다 → 묻기 전에 다시 읽어 창 없이 중앙으로.
    reset({ harness: "claude" }); acct = { mode: "ok", linked: [] }; nodes = [];
    m = mount(fresh());
    { await m.settle(); await sleep(60); acct = { mode: "ok", linked: ["claude"] };
      const r = await send(m, "cancel"); R.C5 = { out: r.out, dialog: r.dialog }; }
    // C6 중앙에 Claude가 연결돼 있어도 로그인 전인 내 공유 PC를 고르면 그 PC의 가져오기로 안내한다.
    reset({ harness: "claude" }); acct = { mode: "ok", linked: ["claude"] }; nodes = [{ ...pc("mac", ["claude"], { claude: false }), shared: true }];
    location.hash = "#/p/17";
    m = mount(fresh());
    { await m.settle(); await sleep(60); await m.choose(".v2-run-node", "mac");
      R.C6 = await send(m, "login");
      nodeRefreshFails = true;
      R.C7 = await send(m, "cancel");
      nodeRefreshFails = false;
      nodes = nodes.map(n => ({ ...n, mine: false }));
      R.C8 = await send(m, "cancel"); }
    location.hash = "";
    //  ── V. 다시 보일 때(#6324) — 가져오기에서 로그인하고 돌아오면 칸에 손대지 않아도 «(로그인 필요)» 가 걷힌다 ──
    const optText = (m, v) => ([...m.p.el.querySelectorAll(".v2-run-node option")].find((o) => o.value === v) || {}).textContent || "";
    const host = () => document.getElementById("host");
    /** 셸 탭 전환 — 칸이 든 자리를 숨기고 보인다(브라우저가 관찰자에 알리는 것을 ioNotify 가 대신한다). */
    const showHost = async (on) => { host().hidden = !on; ioNotify(); await sleep(on ? 300 : 100); };
    let tabHidden = false;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (tabHidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => tabHidden });
    const browserTab = async (on) => { tabHidden = !on; document.dispatchEvent(new Event("visibilitychange")); await sleep(on ? 300 : 100); };
    //  V1 로그인 전인 공유 PC 를 고름 → 셸 탭이 가져오기로 바뀜(칸이 숨는다) → 그 PC 에 로그인 → «로그인을 마쳤어요» 창의 [확인](칸이 다시 보인다)
    reset({ harness: "claude" }); acct = { mode: "ok", linked: ["claude"] }; nodes = [{ ...pc("mac", ["claude"], { claude: false }), shared: true }];
    m = mount(fresh());
    { await m.settle(); await sleep(60); await m.choose(".v2-run-node", "mac");
      const before = optText(m, "mac");
      await showHost(false);
      nodes = [{ ...pc("mac", ["claude"], { claude: true }), shared: true }];
      await sleep(5200);   // 로그인은 칸이 들고 있는 5초 기억보다 오래 걸린다
      const away = optText(m, "mac");
      await showHost(true);
      R.V1 = { before, away, after: optText(m, "mac") }; }
    //  V2 중앙을 고름 · 중앙에 Claude 로그인 없음 → 셸 탭에서 중앙 로그인 → 돌아옴 → «중앙 컴퓨터» (기억 30초를 건너뛰고 읽는다)
    reset({ harness: "claude" }); acct = { mode: "ok", linked: [] }; nodes = [pc("mac", ["claude"], { claude: false })];
    m = mount(fresh());
    { await m.settle(); await sleep(60); await m.choose(".v2-run-node", "central");
      const before = optText(m, "central");
      await showHost(false);
      acct = { mode: "ok", linked: ["claude"] };
      await sleep(5200);
      const away = optText(m, "central");
      await showHost(true);
      R.V2 = { before, away, after: optText(m, "central") }; }
    //  V3 브라우저 탭을 떠나 그 PC 에서 직접 로그인하고 돌아옴(visibilitychange)
    reset({ harness: "claude" }); acct = { mode: "ok", linked: ["claude"] }; nodes = [{ ...pc("mac", ["claude"], { claude: false }), shared: true }];
    m = mount(fresh());
    { await m.settle(); await sleep(60); await m.choose(".v2-run-node", "mac");
      const before = optText(m, "mac");
      await browserTab(false);
      nodes = [{ ...pc("mac", ["claude"], { claude: true }), shared: true }];
      await sleep(5200);
      const away = optText(m, "mac");
      await browserTab(true);
      R.V3 = { before, away, after: optText(m, "mac") }; }
    //  V4 탭을 잦게 오가도 노드 요청은 5초에 한 번 이하 · 중앙 로그인이 필요 없으면 연결 상태를 다시 묻지 않는다
    { await sleep(5200); const n0 = nodeHits, a0 = hits;
      for (let i = 0; i < 4; i++) { await showHost(false); await showHost(true); }
      R.V4 = { nodes: nodeHits - n0, accounts: hits - a0 }; }
    //  V6 프로젝트 칸 — 세션을 보는 동안 칸을 떼어 두었다가 새 세션 자리로 돌아오면 다시 붙인다(panes-parts mountStage).
    //   그 뒤에도 가져오기 탭을 오가면 다시 잰다(떼어 냈다고 지켜보기를 놓으면 여기서 멈춘다).
    reset({ harness: "claude" }); acct = { mode: "ok", linked: ["claude"] }; nodes = [{ ...pc("mac", ["claude"], { claude: false }), shared: true }];
    m = mount(fresh());
    { await m.settle(); await sleep(60); await m.choose(".v2-run-node", "mac");
      const root = m.p.el, parent = root.parentNode;
      root.remove(); ioNotify(); await sleep(100);
      parent.append(root); ioNotify(); await sleep(300);
      const before = optText(m, "mac");
      await showHost(false);
      nodes = [{ ...pc("mac", ["claude"], { claude: true }), shared: true }];
      await sleep(5200);
      await showHost(true);
      R.V6 = { before, after: optText(m, "mac") }; }
    //  V5 destroy() 한 칸은 다시 보임에 답하지 않는다 — 문서 듣개가 화면보다 오래 살지 않는다(두 번 불러도 된다)
    { await sleep(5200); m.p.destroy(); m.p.destroy();
      const n0 = nodeHits;
      await browserTab(false); await browserTab(true); await showHost(false); await showHost(true);
      R.V5 = { nodes: nodeHits - n0 }; }
    delete document.visibilityState; delete document.hidden;
    nodes = [];
    // P4
    reset(); acct = { mode: "500" };
    m = mount(fresh());
    { const s = await m.settle(); R.P4 = { shown: s.v, locked: s.locked, sent: (await m.p.resolve()).harness, hits }; }
    // P5
    reset(); acct = { mode: "ok", linked: ["codex"], delay: 500 };
    m = mount(fresh());
    await sleep(80);
    { const before = m.see(); let done = false;
      const pr = m.p.resolve().then((x) => { done = true; return x; });
      await sleep(100);
      const midDone = done;
      const sent = (await pr).harness;
      R.P5 = { before, midDone, sent, after: m.see().v }; }
    // P6
    reset(); nodes = [pc("mac", ["claude"])]; acct = { mode: "ok", linked: ["codex"] };
    m = mount(fresh());
    await m.settle();
    await m.choose(".v2-run-node", "mac");
    { const onPc = m.see().v; await m.choose(".v2-run-node", "central"); R.P6 = { onPc, onCentral: m.see().v }; }
    // P7
    reset(); nodes = [pc("cx", ["codex"])]; acct = { mode: "ok", linked: ["codex"] };
    m = mount(fresh(), { remember: true });
    await m.settle();
    await m.choose(".v2-run-node", "central");
    await m.choose(".v2-run-prov", "claude");
    { const picked = m.see().v; await m.choose(".v2-run-node", "cx"); const onPc = m.see().v;
      await m.choose(".v2-run-node", "central");
      R.P7 = { picked, onPc, back: m.see().v, remembered: remembered() }; }
    // P8
    reset(); nodes = []; acct = { mode: "ok", linked: ["codex"] };
    m = mount(fresh(), { remember: true });
    { const shown = (await m.settle()).v; const sent = (await m.p.resolve()).harness; R.P8 = { shown, sent, remembered: remembered() }; }
    // P9
    reset(); acct = { mode: "never" };
    m = mount(fresh());
    await sleep(80);
    { const before = m.see(); const t0 = Date.now(); const sent = (await m.p.resolve()).harness;
      R.P9 = { before, sent, waited: Date.now() - t0, after: m.see() }; }
    // P10
    reset(); acct = { mode: "ok", linked: ["codex"] };
    { const a = await fresh().runAi({}); const h1 = hits;
      const shell = await fresh().runAi({ harness: "shell" });
      hits = 0; const b = await fresh().runAi({ harness: "claude" }); const h2 = hits;
      acct = { mode: "ok", linked: [] }; const c = await fresh().runAi({});
      R.P10 = { none: a, hitsNone: h1, shell, chosen: b, hitsChosen: h2, nothing: c }; }
    // P11 — 같은 모듈(연결 상태 기억이 이어진다)
    reset(); acct = { mode: "ok", linked: [] };
    { const RP = fresh(); m = mount(RP); const first = (await m.settle()).v;
      acct = { mode: "ok", linked: ["codex"], delay: 400 };
      await sleep(3300);
      m = mount(RP); await sleep(80);
      const early = m.see(); const late = (await m.settle()).v;
      R.P11 = { first, early, late }; }
    // P12
    reset(); acct = { mode: "ok", linked: ["codex"] };
    { const RP = fresh(); m = mount(RP); const first = (await m.settle()).v; const h1 = hits;
      acct = { mode: "never" };
      await sleep(1000);
      m = mount(RP); await sleep(80);
      R.P12 = { first, h1, second: m.see(), h2: hits }; }
    // P13
    reset(); acct = { mode: "ok", linked: [] };
    { const RP = fresh(); m = mount(RP); const first = (await m.settle()).v;
      acct = { mode: "ok", linked: ["codex"] };
      await sleep(3300);
      const h0 = hits;
      let blurred = false; m.prov.addEventListener("blur", () => { blurred = true; });
      m.prov.focus();
      const focused = document.activeElement === m.prov;
      m.p.el.dispatchEvent(new Event("pointerenter"));
      await sleep(120);
      const open = m.see();
      m.prov.blur();
      if (!blurred) m.prov.dispatchEvent(new Event("blur"));   // 헤드리스가 초점 이벤트를 안 낼 때
      await sleep(30);
      R.P13 = { first, focused, asked: hits - h0, open, left: m.see().v }; }
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html><meta charset="utf-8"><style>html,body{margin:0}</style><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="rpsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, prefix: "run-picker-default-ai-", virtualTimeBudget: 60000, serve: true, timeoutMs: 60000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — 실제 ${JSON.stringify(got)}`); } };
for (const k of ["err", "fatal"]) if (R[k]) { fail++; console.error(`FAIL  장면이 던졌다(${k}) — ${R[k].split("\n")[0]}`); }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const BOTH = ["claude", "codex"];
check(!!R.P1 && R.P1.shown === "codex" && R.P1.sent === "codex" && R.P1.hits >= 1, "P1 고른 적 없음 · ChatGPT 만 연결 → AI 칸 codex · [시키기] 값 codex(서버에 물었다)", R.P1);
//  (#6237) P2 · P3 — 중앙에서 Claude 로 열리려는데 중앙에 Claude 로그인이 없다: 보내기 전에 창을 띄운다(종전엔 그대로 열어 세션 안에서 로그인을 물었다).
check(!!R.P2 && R.P2.shown === "claude" && R.P2.out === null && !!R.P2.dialog && R.P2.dialog.title === "중앙 컴퓨터에 Claude 로그인이 필요합니다"
  && eq(R.P2.dialog.buttons, ["취소", "중앙 컴퓨터에 로그인"]) && R.P2.opened.length === 0 && R.P2.left === false && R.P2.hits >= 1,
  "P2 고른 적 없음 · 연결 없음 → AI 칸 claude · [시키기] 는 중앙 로그인 창 · [취소] 면 보내지 않고 창이 닫힌다", R.P2);
check(!!R.P3 && R.P3.shown === "claude" && R.P3.out === null && !!R.P3.dialog && R.P3.hits >= 1,
  "P3 Claude 를 골라 둠 · 중앙엔 ChatGPT 만 → claude · 중앙에 Claude 로그인이 없어 창(요청은 중앙 로그인을 알려고 한다)", R.P3);
check(!!R.C1 && R.C1.out === null && R.C1.left === false && R.C1.opened.length === 1
  && R.C1.opened[0] === "#/connect/_ai?login=claude&back=%23%2Fp%2F7",
  "C1 [중앙 컴퓨터에 로그인] → 보내지 않고 가져오기의 Claude 중앙 로그인 자리를 새 탭으로(돌아올 주소 = 지금 주소)", R.C1);
check(!!R.C2 && R.C2.label === "중앙 컴퓨터 (로그인 필요)" && !!R.C2.dialog && eq(R.C2.dialog.buttons, ["취소", "🖥 mac 에서 열기", "중앙 컴퓨터에 로그인"])
  && !!R.C2.out && R.C2.out.node === "mac" && R.C2.out.harness === "claude",
  "C2 중앙을 골랐는데 중앙엔 로그인 없음 · 내 PC 엔 있음 → 칸 «(로그인 필요)» · 창의 [mac 에서 열기] → 그 PC 로", R.C2);
check(!!R.C3 && /\(로그인 필요\)$/.test(R.C3.mac) && R.C3.auto === "자동 · 중앙 컴퓨터" && R.C3.dialog === null && !!R.C3.out && R.C3.out.node === "",
  "C3 «자동» · 내 PC 의 Claude 는 로그인 전 · 중앙엔 로그인 → 중앙(창 없음) · 그 PC 줄에 «(로그인 필요)»", R.C3);
check(!!R.C4 && R.C4.dialog === null && !!R.C4.out && R.C4.out.node === "mac", "C4 «자동» · 내 PC 의 Claude 로그인 → 그 PC(창 없음)", R.C4);
check(!!R.C5 && R.C5.dialog === null && !!R.C5.out && R.C5.out.node === "" && R.C5.out.harness === "claude",
  "C5 들고 있던 «중앙 로그인 없음» 은 묻기 전에 다시 읽는다 — 그사이 로그인했으면 창 없이 중앙", R.C5);
check(!!R.C6 && R.C6.out === null && /mac.*Claude.*로그인/.test(R.C6.dialog?.title || "") &&
  R.C6.opened.join() === "#/connect/_ai?login=claude&pc=mac&back=%23%2Fp%2F17",
  "C6 선택한 PC와 AI를 가져오기에 열고 질문을 보내지 않는다", R.C6);
check(!!R.C7 && R.C7.out?.node === "mac" && R.C7.dialog === null && R.C7.opened.length === 0,
  "C7 기기 상태 조회가 실패하면 이전 로그아웃 상태만으로 전송을 막지 않는다", R.C7);
check(!!R.C8 && !R.C8.dialog && R.C8.opened.length === 0, "C8 다른 사람의 공유 기기는 내 로그인 대상으로 열지 않는다", R.C8);
//  (#6324) 다시 보일 때 — 종전엔 칸에 손이 닿거나 [시키기] 를 눌러야 다시 읽어 «(로그인 필요)» 가 남았다.
check(!!R.V1 && /mac \(공유\) \(로그인 필요\)$/.test(R.V1.before) && R.V1.away === R.V1.before && /mac \(공유\)$/.test(R.V1.after),
  "V1 가져오기 탭에서 그 PC 에 로그인하고 [확인] 으로 돌아오면 → 칸에 손대지 않아도 «(로그인 필요)» 가 걷힌다", R.V1);
check(!!R.V2 && R.V2.before === "중앙 컴퓨터 (로그인 필요)" && R.V2.away === R.V2.before && R.V2.after === "중앙 컴퓨터",
  "V2 가져오기 탭에서 중앙 로그인하고 돌아옴 → «중앙 컴퓨터» (30초 기억을 건너뛰고 읽는다)", R.V2);
check(!!R.V3 && /mac \(공유\) \(로그인 필요\)$/.test(R.V3.before) && R.V3.away === R.V3.before && /mac \(공유\)$/.test(R.V3.after),
  "V3 브라우저 탭을 떠나 그 PC 에서 로그인하고 돌아옴 → «(로그인 필요)» 가 걷힌다", R.V3);
check(!!R.V4 && R.V4.nodes <= 1 && R.V4.accounts === 0,
  "V4 탭을 잦게 오가도 노드 요청은 5초에 한 번 이하 · 중앙 로그인이 필요 없으면 연결 상태를 다시 묻지 않는다", R.V4);
check(!!R.V5 && R.V5.nodes === 0, "V5 destroy() 한 칸은 다시 보임에 노드를 읽지 않는다(두 번 불러도 된다)", R.V5);
check(!!R.V6 && /mac \(공유\) \(로그인 필요\)$/.test(R.V6.before) && /mac \(공유\)$/.test(R.V6.after),
  "V6 프로젝트 칸에서 떼었다 다시 붙인 칸도 가져오기 탭을 오간 뒤 «(로그인 필요)» 가 걷힌다", R.V6);
check(!!R.P4 && R.P4.shown === "claude" && R.P4.locked === false && R.P4.sent === "claude" && R.P4.hits >= 1, "P4 연결 상태 요청이 500 → claude · 칸이 열려 있다", R.P4);
check(!!R.P5 && R.P5.before.locked === true && R.P5.before.v === "" && R.P5.midDone === false && R.P5.sent === "codex" && R.P5.after === "codex",
  "P5 답이 늦음 → 답 전에는 값이 서지 않고 잠김 · 그때 누른 [시키기] 는 답을 기다려 codex", R.P5);
check(!!R.P6 && R.P6.onPc === "claude" && R.P6.onCentral === "codex", "P6 Claude 만 띄우는 PC → claude · 중앙으로 바꾸면 연결한 codex", R.P6);
check(!!R.P7 && R.P7.picked === "claude" && R.P7.onPc === "codex" && R.P7.back === "claude" && R.P7.remembered === "claude",
  "P7 사람이 Claude 를 고름 → Codex 만 띄우는 PC 에서는 codex · 돌아오면 claude · 기억에 claude", R.P7);
check(!!R.P8 && R.P8.shown === "codex" && R.P8.sent === "codex" && R.P8.remembered === "", "P8 기본값으로 선 AI 는 기억에 저장하지 않는다", R.P8);
check(!!R.P9 && R.P9.before.locked === true && R.P9.sent === "claude" && R.P9.waited >= 3000 && R.P9.waited <= 5000 && R.P9.after.v === "claude" && R.P9.after.locked === false,
  "P9 연결 상태 요청이 끝내 안 옴 → [시키기] 는 4초 뒤 claude 로 열린다(갇히지 않음)", R.P9);
check(!!R.P10 && R.P10.none === "codex" && R.P10.hitsNone === 1 && R.P10.shell === "codex" && R.P10.chosen === "claude" && R.P10.hitsChosen === 0 && R.P10.nothing === "claude",
  "P10 칸 없이 여는 자리 → 고른 적 없으면 읽고 codex · 고른 적 있으면 그 AI(요청 0건) · 연결 없으면 claude", R.P10);
check(!!R.P11 && R.P11.first === "claude" && R.P11.early.locked === true && R.P11.early.v === "" && R.P11.late === "codex",
  "P11 연결 없음 → 그 뒤 ChatGPT 연결 → 새 줄은 Claude 로 서지 않고 기다렸다가 codex", R.P11);
check(!!R.P12 && R.P12.first === "codex" && R.P12.h1 >= 1 && R.P12.second.v === "codex" && R.P12.second.locked === false && R.P12.h2 === R.P12.h1,
  "P12 ChatGPT 연결을 읽은 뒤 곧 새 줄 → 기다림 없이 codex · 요청이 늘지 않는다", R.P12);
check(!!R.P13 && R.P13.first === "claude" && R.P13.focused === true && R.P13.asked >= 1 && R.P13.open.v === "claude" && eq(R.P13.open.opts, BOTH) && R.P13.left === "codex",
  "P13 AI 칸에 초점을 둔 동안은 그대로 · 칸을 떠나면 연결한 codex", R.P13);
check(Array.isArray(R.pageErrors) && R.pageErrors.length === 0, "E1 페이지 오류 없음", R.pageErrors);
console.log(fail ? `\n${fail}건 실패 · ${pass}건 통과` : `\nrun-picker-default-ai: ${pass}건 통과`);
process.exit(fail ? 1 : 0);
