// #6657 · #6745 — [환경설정 ▸ AI 계정] 을 실제 크롬에서 돌린다(진짜 설정 창 · 가짜 서버).
//  무엇을 지키나: 내 계정과 워크스페이스 계정이 갈려 보이고, 구성원에게 워크스페이스 쪽은 이름만 보이며(누를 것 없음), 할당 · 승격 전에는 약관을 한 번 말하고,
//  상태마다 단추가 맞고, 누르면 맞는 서버 길을 부른다. 하다 만 로그인은 흔적을 남기지 않는다.
// 실행: npm run build && node scripts/ai-account-pane-runtime.test.mjs      (SHOT=<폴더> 를 주면 장면마다 페이지를 남긴다)
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const CSS = ["01-base.css", "02-shell.css", "03-components.css", "06-learn.css", "13-projects.css", "40-v2.css", "46-v2-me.css", "90-dark.css"].map((f) => path.join(ROOT, "public/styles", f));
const bundle = buildSync({
  stdin: { contents: "import { openMeModal } from './web/v2/me-modal.ts'; import { state } from './web/core.ts'; import { limitText } from './web/lib/ai-account-pane-view.ts'; export { openMeModal, state, limitText };", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "AI", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

function PAGE_SETUP() {
  window.J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  window.calls = []; window.gets = 0;
  const use = (state, until, via) => ({ state, until: until || null, via_login: !!via });
  window.use = use;
  window.base = () => ({
    accounts: [
      { key: "claude", label: "Claude Code", installed: true, loggedIn: true, canLogout: true, scope: "isolated" },
      { key: "codex", label: "Codex", installed: true, loggedIn: false, scope: "isolated" },
      { key: "gemini", label: "Gemini", installed: true, loggedIn: false }, { key: "grok", label: "Grok", installed: true, loggedIn: true }],
    devices: [
      { id: "imac", name: "아이맥", online: true, harnesses: ["claude", "codex"], logins: { claude: true, codex: false }, remoteAi: true, mine: true },
      { id: "mini", name: "사무실 맥미니", online: false, harnesses: ["claude", "codex"], logins: { claude: true, codex: true }, mine: true }],
    work: {
      harnesses: [{ key: "claude", label: "Claude", kind: "claude_oauth" }, { key: "codex", label: "ChatGPT", kind: "codex_auth" }],
      mine: { ai: { claude: use("ok"), codex: use("ok") }, default: "claude", fallback: true, using: "claude" },
      team: [{ member: "me", name: "원준", is_me: true, key: "claude", partial: false, ...use("ok") }],
      runner: { member: "me", name: "원준", source: "db", is_me: true },
      is_admin: true, can_change_runner: true, session_login_allowed: true,
    },
    ai: {
      mine: [acc("anthropic", "me", { agents: [{ key: "liv", name: "리브" }] }), acc("openai", "me"), acc("anthropic", X1, { name: "예비 Max", primary: false, via: undefined, state: "limit", until: new Date(2099, 11, 24, 9).toISOString() })],
      workspace: [acc("anthropic", "sm", { owner: "sm", owner_name: "상민", shared: true }), { ...acc("anthropic", "workspace"), id: "key:anthropic:workspace", kind: "key", owner: null, owner_name: null, primary: false }],
      is_admin: true, first: false, daily_tokens: 5000000,
      agents: [{ key: "liv", name: "리브", provider: "anthropic" }, { key: "raon", name: "라온", provider: "anthropic" }, { key: "gpt", name: "지피", provider: "openai" }],
    }, mode: "page", stored: false, central: null, creds: [{ kind: "anthropic_api_key", scope_key: "", label: "회사 키", meta: { workspace_id: "wrkspc_1" } }],
  });
  window.X1 = "own-claude-00000000000000a1";
  window.acc = (provider, id, o) => ({ id: `login:${provider}:${id}`, kind: "login", provider, owner: "me", owner_name: "원준", name: null, primary: true, via: "home", state: "ready", until: null, agents: [], shared: false, ...o });
  const AC = "/api/ui/ai/accounts";
  window.srv = window.base();
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href), p = u.pathname, post = init && init.method === "POST";
    if (post) window.calls.push(p.replace("/api/ui", "") + " " + String(init.body || ""));
    if (p === "/api/ui/me/ai-accounts") return window.srv.down ? J({ error: "x" }, 503) : J({ accounts: window.srv.accounts, devices: window.srv.devices });
    if (p === "/api/ui/me/ai-accounts/identity") return J({ identity: u.searchParams.get("ai") + "@example.test" });
    if (p === "/api/ui/me/headless") return window.srv.workDown ? J({ error: "x" }, 503) : J(window.srv.work);
    //  내 계정 · 워크스페이스 계정(#6745) — 서버(capabilities/ai-accounts)와 같은 길 · 같은 답.
    if (p === AC) return window.srv.aiDown ? J({ error: "x" }, 503) : window.srv.aiScope ? J({ error: "x" }, 403) : window.srv.aiHuman ? J({ code: "human_only", error: "AI 계정은 사람이 화면에서 관리합니다" }, 403) : J(window.srv.ai);
    if (p.startsWith(AC)) {
      const b = post ? JSON.parse(init.body) : {}, v = window.srv.ai, at = v.mine.find((x) => x.id === b.id), NEW = "login:" + (b.provider || "anthropic") + ":own-claude-00000000000000b2";
      if (p === AC + "/login/start") return J({ ok: true, id: b.id || NEW, mode: window.srv.mode });
      if (p === AC + "/login/state") { const id = u.searchParams.get("id"); if (window.srv.stored && !v.mine.some((x) => x.id === id)) v.mine.push({ ...acc("anthropic", "x"), id, primary: false, via: undefined }); return J({ step: "browser", url: "https://claude.example.test/authorize", needsPaste: true, stored: window.srv.stored }); }
      if (p === AC + "/login/paste") { window.srv.stored = true; return J({ ok: true }); }
      if (p === AC + "/login/token") { v.mine.push({ ...acc("openai", "x"), id: b.id, primary: false, via: undefined }); return J({ ok: true }); }
      if (p === AC + "/login/cancel") return J({ ok: true });
      if (p === AC + "/order") { const k = b.list; v[k] = b.ids.map((id) => v[k].find((x) => x.id === id)); }
      if (p === AC + "/share") { at.shared = true; delete at.shared_changed; v.workspace.push(at); v.first = false; }
      if (p === AC + "/unshare") { v.workspace = v.workspace.filter((x) => x.id !== b.id); if (at) at.shared = false; }
      if (p === AC + "/assign") at.agents = [...at.agents.filter((a) => a.key !== b.agent), v.agents.find((a) => a.key === b.agent)];
      if (p === AC + "/unassign") at.agents = at.agents.filter((a) => a.key !== b.agent);
      if (p === AC + "/remove") v.mine = v.mine.filter((x) => x.id !== b.id);
      if (p === AC + "/rename") for (const x of [...v.mine, ...v.workspace]) if (x.id === b.id) x.name = b.name || null;
      return J(v);
    }
    if (p === "/api/ui/org/credentials") return J({ credentials: window.srv.creds });
    if (p === "/api/ui/me/ai-login/state") { const c = window.srv.central; if (c && ++c.n === 2) c.done(); return J({ step: "browser", url: "https://claude.example.test/login", needsPaste: true, loggedIn: !!c && c.n >= 2 }); }
    if (p === "/api/ui/me/ai-login/start") return J({ id: "job1", state: "running", url: "https://claude.example.test/login" });
    if (p === "/api/ui/ai-account") return J({ seats: [], settings: {} });
    if (p === "/api/ui/me/headless/prefs") { const b = JSON.parse(init.body); Object.assign(window.srv.work.mine, b); if (b.default) window.srv.work.mine.using = b.default; return J({ ok: true }); }
    return J({ ok: true });
  };
  AI.state.me = { userId: "me", name: "원준", role: "admin", scopes: ["admin"] };
  window.sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  window.pane = () => document.querySelector(".v2ac");
  window.txt = (e) => (e ? e.textContent.replace(/\s+/g, " ").trim() : null);
  window.$$ = (s, r) => [...(r || pane()).querySelectorAll(s)];
  window.byText = (t, r) => $$("button, a", r).find((b) => txt(b) === t);
  window.sections = () => $$(".v2ac-sec").map((s) => ({ h: txt(s.querySelector("h4")), rows: $$("li", s).map((l) => ({ n: txt(l.querySelector("b")), st: txt(l.querySelector(".v2ac-st")), bs: $$(".v2ac-ac > button, .v2ac-ac > .v2ac-mn > button", l).map(txt) })) }));
  window.sec = (h) => $$(".v2ac-sec").find((x) => txt(x.querySelector("h4")).startsWith(h));
  window.rowsOf = (h) => (sections().find((x) => x.h.startsWith(h)) || { rows: null }).rows;
  /** 자동 실행 쪽의 묶음 둘. */
  window.rows = () => sections().filter((x) => !/^워크스페이스 계정|^내 /.test(x.h));
  window.menuOf = (id) => pane().querySelector(`[data-f="menu:${id}"]`);
  window.box = () => { const b = pane().querySelector(".v2ac-sub"); return b && { t: txt(b), bs: $$("button", b).filter((x) => !x.hidden).map(txt), inputs: $$("input, textarea", b).map((x) => x.placeholder), options: $$("option", b).map(txt) }; };
  window.pickMenu = async (id, text) => { menuOf(id).click(); await sleep(30); const m = $$(".v2ac-mp button").map(txt); if (text) { byText(text, pane().querySelector(".v2ac-mp")).click(); await sleep(60); } return m; };
  window.press = async (text, ms = 200) => { byText(text, pane().querySelector(".v2ac-sub")).click(); await sleep(ms); };
  window.scene = async (edit, aiTab) => {
    document.querySelectorAll("dialog, .overlay, .modal-back").forEach((d) => d.remove());
    const x = document.querySelector(".v2me-x, [aria-label='닫기']"); if (x) x.click();
    window.srv = window.base(); if (edit) edit(window.srv); window.calls.length = 0;
    AI.openMeModal({ tab: "aiacct", ...(aiTab ? { aiTab } : {}) });
    //  다 읽을 때까지 기다린다 — 정한 시간만 기다리면 느린 CI 에서 첫 장면이 «불러오는 중» 인 채로 재어진다(2026-12-21 대기줄에서 세 번 떨어졌다).
    for (let i = 0; i < 400 && (!pane() || pane().querySelector(".loading-caption, .skeleton, [aria-busy=true]")); i++) await sleep(25);
    await sleep(100);
  };
}
async function PAGE_MAIN() {
  const R = {};
  const step = async (k, f) => { try { R[k] = await f(); } catch (e) { R[k] = { err: String((e && e.stack) || e).slice(0, 400) }; } };
  const W = (f) => (s) => f(s.work);
  const over = () => { const c = document.querySelector(".v2me-cont") || pane(); return c.scrollWidth - c.clientWidth; };
  const small = () => $$("*").filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && e.getClientRects().length && parseFloat(getComputedStyle(e).fontSize) < 13).map(txt);
  const blue = () => $$(".btn-primary").length;
  const C = "login:anthropic:me", G = "login:openai:me", E1 = "login:anthropic:" + X1, look = () => ({ rows: rowsOf("내 계정"), over: over(), small: small(), blue: blue() });
  const subs = (h) => $$("li .v2ac-ml", sec(h)).map(txt);
  await step("mine", async () => { await scene(); const m = []; for (const id of [C, G, E1]) m.push(await pickMenu("a:" + id)); document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); await sleep(50); return { ...look(), tabs: $$(".v2ac-tabs button").map(txt), sel: txt(pane().querySelector(".v2ac-tabs [aria-selected=true]")), subs: subs("내 계정"), m, pcs: $$(".v2ac-pcs button").map(txt), dev: rowsOf("내 컴퓨터의 로그인"), all: sections().map((x) => x.h) }; });
  await step("off", async () => { byText("사무실 맥미니").click(); await sleep(50); return rowsOf("내 컴퓨터"); });
  await step("lentpc", async () => { await scene((s) => { s.devices = [{ id: "guest-1", name: "내 맥 (격리)", online: true, harnesses: ["claude", "codex"], logins: { claude: true, codex: false }, lent: ["claude"], remoteAi: true, mine: true }]; }); const rows = rowsOf("내 컴퓨터의 로그인"), sub = txt(sec("내 컴퓨터의 로그인").querySelector("li .v2ac-ml")), m = await pickMenu("guest-1:claude"); return { rows, sub, m }; });
  const none = (s) => { s.ai.mine = []; s.accounts[0].loggedIn = false; };
  await step("empty", async () => { await scene((s) => { none(s); s.devices = []; }); return { ...look(), all: sections().map((x) => x.h) }; });
  const joins = (s) => { s.central = { n: 0, done: () => { s.ai.mine = [acc("anthropic", "me")]; } }; };
  await step("central", async () => { await scene((s) => { none(s); joins(s); s.ai.first = true; s.ai.workspace = []; }); byText("로그인", sec("내 계정")).click(); await sleep(300); const b0 = box(), page = byText("로그인 페이지 열기").getAttribute("href"); await sleep(4600); const b1 = box(), before = calls.length; await press("승격"); return { b0, page, b1, before, calls: [...calls], rows: rowsOf("내 계정"), open: !!box() }; });
  await step("onlyMe", async () => { await scene((s) => { none(s); joins(s); s.ai.first = true; }); byText("로그인", sec("내 계정")).click(); await sleep(5000); calls.length = 0; await press("나만 쓰기"); return { calls: [...calls], open: !!box() }; });
  await step("notFirst", async () => { await scene((s) => { none(s); joins(s); }); byText("로그인", sec("내 계정")).click(); await sleep(5000); return { open: !!box(), rows: rowsOf("내 계정") }; });
  await step("add", async () => { await scene(); byText("계정 추가").click(); await sleep(50); const choose = box(); calls.length = 0; await press("Claude"); const b = box(); pane().querySelector(".v2ac-sub input").value = "the-code"; await press("연결", 2700); const named = box(); pane().querySelector(".v2ac-sub input").value = "영업팀"; await press("이름 저장"); return { choose, b, named, calls: [...calls], names: rowsOf("내 계정").map((x) => x.n), open: !!box() }; });
  await step("addFirst", async () => { await scene((s) => { s.ai.first = true; s.ai.workspace = []; }); byText("계정 추가").click(); await sleep(50); await press("Claude"); pane().querySelector(".v2ac-sub input").value = "c"; await press("연결", 2700); const a = box(); await press("나만 쓰기"); return { a, b: box() }; });
  await step("quit", async () => { await scene(); byText("계정 추가").click(); await sleep(50); calls.length = 0; await press("Claude"); await press("취소"); return { calls: [...calls], open: !!box(), n: rowsOf("내 계정").length }; });
  await step("token", async () => { await scene((s) => { s.mode = "token"; }); byText("계정 추가").click(); await sleep(50); calls.length = 0; await press("ChatGPT"); const b = box(); pane().querySelector(".v2ac-sub textarea").value = " {} "; await press("연결"); return { b, calls: calls.filter((c) => /token|cancel/.test(c)) }; });
  await step("order", async () => { await scene(); calls.length = 0; await pickMenu("a:" + G, "순서 올리기"); await sleep(200); return { calls: [...calls], rows: rowsOf("내 계정").map((x) => [x.n, x.st]), focus: document.activeElement.dataset.f }; });
  await step("assign", async () => { await scene(); await pickMenu("a:" + C, "에이전트에 할당"); const b = box(), before = calls.length, o = over(); await press("할당"); return { b, before, o, calls: [...calls], st: rowsOf("내 계정")[0].st }; });
  await step("unassign", async () => { calls.length = 0; await pickMenu("a:" + C, "리브 할당 해제"); await sleep(200); return { calls: [...calls], st: rowsOf("내 계정")[0].st }; });
  await step("promote", async () => { await scene(); await pickMenu("a:" + G, "워크스페이스 계정으로 승격"); const b = box(), before = calls.length; await press("취소"); const kept = calls.length; await pickMenu("a:" + G, "워크스페이스 계정으로 승격"); await press("승격"); const m = await pickMenu("a:" + G, "워크스페이스 계정에서 빼기"), undo = box(); await press("빼기"); return { b, before, kept, m, undo, calls: [...calls] }; });
  await step("logout", async () => { await scene((s) => { s.ai.mine[0].shared = true; }); await pickMenu("a:" + C, "로그아웃"); const b = box(), before = calls.length; await press("로그아웃", 400); return { b, before, calls: [...calls] }; });
  await step("logout2", async () => { await scene(); await pickMenu("a:" + E1, "로그아웃"); const b = box(); await press("로그아웃"); const one = [...calls]; await scene((s) => { s.work.mine.ai.claude = use("none"); s.ai.mine[0].agents = []; }); await pickMenu("a:" + C, "로그아웃"); await press("로그아웃", 400); return { b, one, plain: [...calls] }; });
  await step("logout3", async () => { await scene((s) => { s.workDown = true; s.ai.mine[0].agents = []; }); await pickMenu("a:" + C, "로그아웃"); await press("로그아웃", 300); const down = [...calls], left = !!box(); window.srv.workDown = false; await press("로그아웃", 500); return { down, left, then: [...calls] }; });
  await step("again", async () => { const go = async (at, k) => { await scene((s) => { s.ai.mine[at].state = "login"; }); const r = rowsOf("내 계정")[at], bl = blue(), m = await pickMenu("a:" + [C, G, E1][at]); document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); calls.length = 0; byText("다시 로그인").click(); await sleep(200); const c = [...calls]; await press("취소"); return { r, bl, m, c, end: calls.slice(c.length) }; }; return [await go(0), await go(2)]; });
  await step("moved", async () => { await scene((s) => { Object.assign(s.ai.mine[0], { shared: true, shared_changed: true }); s.ai.mine[1].agents = [{ key: "gpt", name: "지피", changed: true }]; }); const r = rowsOf("내 계정"); byText("다시 할당").click(); await sleep(50); const b = box(); return { r, b }; });
  await step("ws", async () => { await scene(null, "workspace"); const m = [await pickMenu("w:login:anthropic:sm"), await pickMenu("w:key:anthropic:workspace")]; document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); await sleep(50); return { rows: rowsOf("워크스페이스 계정"), subs: subs("워크스페이스 계정"), m, foot: $$(".v2ac-ft button", sec("워크스페이스 계정")).map(txt), over: over(), small: small(), blue: blue(), all: sections().map((x) => x.h) }; });
  await step("wsApp", async () => { AI.state.me.scopes = ["memory"]; await scene((s) => { s.ai.workspace = s.ai.workspace.slice(0, 1); }, "workspace"); const foot = $$(".v2ac-ft button", sec("워크스페이스 계정")).map(txt); await scene(null, "workspace"); const m = await pickMenu("w:key:anthropic:workspace"); AI.state.me.scopes = ["admin"]; await scene(null, "workspace"); return { foot, m }; });
  await step("wsOrder", async () => { calls.length = 0; await pickMenu("w:key:anthropic:workspace", "순서 올리기"); await sleep(200); return { calls: [...calls], rows: rowsOf("워크스페이스 계정").map((x) => [x.n, x.st]) }; });
  await step("wsDrop", async () => { await scene(null, "workspace"); await pickMenu("w:login:anthropic:sm", "목록에서 빼기"); const b = box(); await press("빼기"); return { b, calls: [...calls], rows: rowsOf("워크스페이스 계정").map((x) => x.n) }; });
  await step("wsAdd", async () => { await scene(null, "workspace"); byText("내 계정 승격").click(); await sleep(50); const b = box(); await press("내 ChatGPT"); const c = box(); await press("승격"); return { b, c, calls: [...calls], rows: rowsOf("워크스페이스 계정").map((x) => x.n) }; });
  await step("key", async () => { await scene((s) => { s.ai.workspace = []; s.ai.mine = s.ai.mine.slice(0, 1); }, "workspace"); const r = { empty: rowsOf("워크스페이스 계정"), foot: $$(".v2ac-ft button", sec("워크스페이스 계정")).map(txt) }; byText("API 키 추가").click(); await sleep(50); r.b = box(); r.kind = pane().querySelector(".v2ac-sub input").type; pane().querySelector(".v2ac-sub input").value = " sk-ant-1 "; await press("추가"); r.calls = [...calls]; await scene(null, "workspace"); await pickMenu("w:key:anthropic:workspace", "키 바꾸기"); pane().querySelector(".v2ac-sub input").value = "sk-ant-2"; await press("바꾸기"); r.change = [...calls]; return r; });
  await step("wsMember", async () => { await scene((s) => { s.ai.is_admin = false; s.work.is_admin = false; s.work.can_change_runner = false; s.work.runner = { member: null, name: null, source: "db", is_me: false }; s.work.team = [{ name: "상민", is_me: false, key: "claude", partial: false }]; s.work.mine.ai = { claude: use("ok", null, true), codex: use("none") }; s.ai.workspace = s.ai.workspace.map(({ kind, provider, owner_name, name }) => ({ kind, provider, owner_name, name })); }, "workspace"); const w = sec("워크스페이스 계정"); return { rows: rowsOf("워크스페이스 계정"), btns: $$("button", w).length, off: w.classList.contains("off"), h: txt(w.querySelector("h4")), all: sections().map((x) => x.h), dim: !!pane().querySelector(".v2ac-tabs .off") }; });
  await step("aiDown", async () => { await scene((s) => { s.aiDown = true; }); const a = txt(sec("내 계정")), dev = rowsOf("내 컴퓨터").length; $$(".v2ac-tabs button")[1].click(); await sleep(50); return { a, dev, b: txt(sec("워크스페이스 계정")), rest: rows().length }; });
  await step("aiHuman", async () => { await scene((s) => { s.aiHuman = true; }); const a = txt(sec("내 계정")), dev = rowsOf("내 컴퓨터").length; $$(".v2ac-tabs button")[1].click(); await sleep(50); return { a, dev, b: txt(sec("워크스페이스 계정")), rest: rows().length }; });
  await step("aiScope", async () => { await scene((s) => { s.aiScope = true; }); const a = txt(sec("내 계정")), dev = rowsOf("내 컴퓨터").length; $$(".v2ac-tabs button")[1].click(); await sleep(50); return { a, dev, b: txt(sec("워크스페이스 계정")), rest: rows().length }; });
  await step("oneHome", async () => { await scene((s) => { for (const a of s.accounts) a.scope = "shared"; s.ai.mine = []; }); const pcs = $$(".v2ac-pcs button").map(txt); calls.length = 0; byText("로그인", sec("내 계정")).click(); await sleep(200); const c = [...calls]; await press("취소"); byText("중앙 컴퓨터").click(); await sleep(80); return { pcs, c, dev: rowsOf("내 컴퓨터") }; });
  await step("admin", async () => { await scene(null, "workspace"); return { rows: rows(), over: over(), small: small(), sw: txt(pane().querySelector(".v2ac-swr")), blue: blue(), dim: $$(".v2ac-sec.off, .v2ac-tabs .off").length }; });
  await step("def", async () => { $$('[data-f="menu:w:codex"]')[0].click(); const m = $$(".v2ac-mp button").map(txt); byText("기본으로 쓰기").click(); await sleep(250); return { m, calls: [...calls], rows: rows()[1].rows, sw: txt(pane().querySelector(".v2ac-swr")) }; });
  await step("fall", async () => { calls.length = 0; pane().querySelector('[data-f="fall"]').click(); await sleep(250); return { calls: [...calls], on: pane().querySelector('[data-f="fall"]').getAttribute("aria-checked"), focus: document.activeElement.dataset.f }; });
  await step("cut", async () => { await scene(W((w) => { w.mine.ai.codex = use("none"); }), "workspace"); pane().querySelector('[data-f="menu:w:claude"]').click(); byText("연결 끊기").click(); const ask = txt(pane().querySelector(".v2ac-sub")); byText("연결 끊기", pane().querySelector(".v2ac-sub")).click(); await sleep(200); return { ask, calls: [...calls], sw: $$('[data-f="fall"]').length }; });
  await step("limit", async () => { await scene(W((w) => { w.mine.ai.claude = use("limit", new Date(2099, 11, 24, 9).toISOString()); w.mine.using = "codex"; w.team[0] = { ...w.team[0], ...use("limit") }; }), "workspace"); return { rows: rows(), over: over(), blue: blue() }; });
  await step("expired", async () => { await scene(W((w) => { w.mine.ai.claude = use("expired"); w.mine.using = "codex"; }), "workspace"); return { rows: rows()[1].rows, blue: blue() }; });
  await step("none", async () => { await scene(W((w) => { w.mine.ai = { claude: use("none"), codex: use("none") }; w.mine.using = null; w.team = []; w.runner = { member: null, name: null, source: "default", is_me: false }; }), "workspace"); const before = rows().map((x) => x.h); byText("정하기").click(); await sleep(50); return { before, r: rows(), b: blue(), calls: [...calls], ask: $$(".v2ac-sub").length }; });
  await step("via", async () => { await scene(W((w) => { w.mine.ai = { claude: use("ok", null, true), codex: use("none") }; }), "workspace"); return rows()[1].rows; });
  const other = (w) => { w.team = [{ member: "sm", name: "상민", is_me: false, key: "claude", partial: false, ...use("ok") }]; w.runner = { member: "sm", name: "상민", source: "db", is_me: false }; };
  await step("replace", async () => { await scene(W(other), "workspace"); const r = rows()[0].rows; byText("바꾸기").click(); const ask = txt(pane().querySelector(".v2ac-sub")); byText("바꾸기", pane().querySelector(".v2ac-sub")).click(); await sleep(200); return { r, ask, calls: [...calls] }; });
  await step("app", async () => { await scene(W((w) => { other(w); w.can_change_runner = false; }), "workspace"); const kept = rows()[0].rows; await scene(W((w) => { w.team = []; w.runner = { member: null, name: null, source: "default", is_me: false }; w.can_change_runner = false; }), "workspace"); byText("정하기").click(); byText("정하기", pane().querySelector(".v2ac-sub")).click(); await sleep(200); return { kept, calls: [...calls] }; });
  await step("member", async () => { await scene((s) => { const w = s.work; other(w); w.team = [{ name: "상민", is_me: false, key: "claude", partial: false }]; w.is_admin = false; w.can_change_runner = false; s.ai.is_admin = false; s.ai.workspace = [{ kind: "login", provider: "anthropic", owner_name: "상민", name: null }]; }, "workspace"); const t = sec("팀 워크스페이스 관리"); return { tab: txt($$(".v2ac-tabs button")[1]), dim: txt(pane().querySelector(".v2ac-tabs .off")), rows: rows(), btns: $$("button, a", t).length, over: over(), bg: getComputedStyle(t.querySelector(".v2ac-bx")).backgroundColor !== getComputedStyle($$(".v2ac-sec:not(.off) .v2ac-bx")[0]).backgroundColor }; });
  await step("keys", async () => { const b = $$('[data-f="menu:w:claude"]')[0]; b.click(); const openN = $$(".v2ac-mp").length; document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return { openN, after: $$(".v2ac-mp").length, modal: !!pane(), focus: document.activeElement.dataset.f }; });
  await step("down", async () => { await scene((s) => { s.down = true; }); const a = txt(pane()), mine = rowsOf("내 계정").length; $$(".v2ac-tabs button")[1].click(); return { a, mine, work: rows().length }; });
  await step("time", async () => { const now = new Date(2026, 11, 24, 7); return [AI.limitText(null, now), AI.limitText("bad", now), AI.limitText(new Date(2026, 11, 24, 0).toISOString(), now), AI.limitText(new Date(2026, 11, 25, 12, 30).toISOString(), now)]; });
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}
const links = CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("");
const html = (main) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">${links}<body><pre id=out hidden></pre><div id=toasts></div><script>window.addEventListener("error",(e)=>{const o=document.getElementById("out");if(!o.textContent)o.textContent=JSON.stringify({pageError:e.message+" @"+e.lineno+" "+((e.error&&e.error.stack)||"").slice(0,300)})+"ENDRESULT"})</script><script>${bundle.replace(/<\/script/gi, "<\\/script")}</script><script>(${PAGE_SETUP})();${main}</script>`;
if (process.env.SHOT) {
  mkdirSync(process.env.SHOT, { recursive: true });
  for (const f of CSS) writeFileSync(path.join(process.env.SHOT, path.basename(f)), readFileSync(f));
  const sm = 'w.team=[{member:"sm",name:"상민",is_me:false,key:"claude",partial:false,...use("ok")}];w.runner={member:"sm",name:"상민",source:"db",is_me:false};';
  const S = {
    mine: "scene()", menu: 'scene().then(()=>pickMenu("a:login:anthropic:me"))', assign: 'scene().then(()=>pickMenu("a:login:anthropic:me","에이전트에 할당"))', promote: 'scene().then(()=>pickMenu("a:login:openai:me","워크스페이스 계정으로 승격"))',
    empty: 'scene(s=>{s.ai.mine=[];s.accounts[0].loggedIn=false})', adding: 'scene().then(async()=>{byText("계정 추가").click();await sleep(50);await press("Claude")})', choose: 'scene().then(()=>byText("계정 추가").click())',
    bad: 'scene(s=>{s.ai.mine[0].state="login";Object.assign(s.ai.mine[1],{shared:true,shared_changed:true})})',
    first: 'scene(s=>{s.ai.mine=[];s.accounts[0].loggedIn=false;s.ai.first=true;s.ai.workspace=[];s.central={n:0,done(){s.ai.mine=[acc("anthropic","me")]}}}).then(async()=>{byText("로그인",sec("내 계정")).click();await sleep(5000)})',
    ws: 'scene(null,"workspace")', wsNone: 'scene(s=>{s.ai.workspace=[]},"workspace")',
    member: `scene(s=>{const w=s.work;${sm}w.is_admin=false;w.can_change_runner=false;w.mine.ai={claude:use("ok",null,true),codex:use("none")};s.ai.is_admin=false;s.ai.workspace=s.ai.workspace.map(({kind,provider,owner_name,name})=>({kind,provider,owner_name,name}))},"workspace")`,
    adv: 'scene().then(()=>AI.openMeModal({tab:"aiacct"}))',   // #6702 — 자주 쓰지 않는 둘은 이 칸 맨 아래에 선다
  };
  for (const [k, js] of Object.entries(S)) writeFileSync(path.join(process.env.SHOT, k + ".html"), html(js));
}
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 30).join("\n     ")}`); } };
const eq = assert.deepEqual;
const SIZES = ["390,844", "768,1000", "1440,900"], doms = SIZES.map((size) => dumpDom(chrome, { html: html(`(${PAGE_MAIN})()`), serve: true, copy: CSS, prefix: "ai-account-", virtualTimeBudget: 60000, timeoutMs: 60000, args: [`--window-size=${size}`] }));
for (const [i, size] of SIZES.entries()) {
  const got = readOut(await doms[i]);
  if (!got.text) { console.log(`FAIL 결과 없음 (${size}) — ${got.out}`); process.exit(1); }
  const r = JSON.parse(got.text);
  if (r.pageError) { console.log("FAIL 페이지 오류 — " + r.pageError); process.exit(1); }
  const T = (n, f) => t(`${n} (${size})`, f);
  const row = (n, st, ...bs) => ({ n, st, bs });
  const C = "login:anthropic:me", G = "login:openai:me", X = "login:anthropic:own-claude-00000000000000a1", B = "login:anthropic:own-claude-00000000000000b2", AC = "/ai/accounts";
  const LIMIT = "한도 초과 · 12월 24일 오전 9시에 풀림", TERMS = "Claude 약관은 개인 구독을 다른 사람의 일에 쓰는 것을 제한합니다.";
  T("A1 내 계정 — 차례 · 이메일 · 상태 · 지금 쓰는 것은 앞에서부터 막히지 않은 첫째 · 아래에는 내 컴퓨터만", () => {
    eq(r.mine.tabs, ["내 계정", "워크스페이스 계정"]); eq(r.mine.sel, "내 계정"); eq(r.mine.all, ["내 계정", "내 컴퓨터의 로그인"]);
    eq(r.mine.rows.slice(0, 3), [row("Claude", "사용 중 · 리브에 할당", "관리"), row("ChatGPT", null, "관리"), row("예비 Max", LIMIT, "관리")]); eq(r.mine.rows.length, 4, "마지막 줄은 [계정 추가]");
    eq(r.mine.subs, ["1순위 · claude@example.test", "2순위 · codex@example.test", "3순위 · Claude"]); eq(r.mine.pcs, ["아이맥", "사무실 맥미니"], "중앙 컴퓨터는 «내 계정» 이 보인다"); eq(r.mine.dev.map((x) => x.n), ["Claude", "ChatGPT"]);
  });
  T("A2 관리 메뉴 — 할 수 있는 것만", () => eq(r.mine.m, [
    ["순서 내리기", "에이전트에 할당", "리브 할당 해제", "워크스페이스 계정으로 승격", "계정 바꾸기", "로그아웃"],
    ["순서 올리기", "순서 내리기", "에이전트에 할당", "워크스페이스 계정으로 승격", "계정 바꾸기", "로그아웃"],
    ["순서 올리기", "에이전트에 할당", "워크스페이스 계정으로 승격", "이름 바꾸기", "계정 바꾸기", "로그아웃"]]));
  T("P2b ★ 중앙의 로그인을 빌려 쓰는 컴퓨터(격리 실행)는 내 계정으로 돈다고 말하고, 다른 계정으로 로그인하는 길만 둔다 — 로그아웃은 없다", () => {
    eq(r.lentpc.rows, [row("Claude", null, "관리"), row("ChatGPT", null, "로그인")]); eq(r.lentpc.sub, "내 계정으로 실행합니다"); eq(r.lentpc.m, ["다른 계정으로 로그인"]);
  });
  T("P2 꺼진 컴퓨터는 상태만", () => eq(r.off, [row("Claude", "꺼져 있음"), row("ChatGPT", "꺼져 있음")]));
  T("A3 로그인한 적이 없으면 줄마다 [로그인] · 파란 단추 하나 · 컴퓨터가 없으면 그 칸도 없다", () => { eq(r.empty.rows, [row("Claude", null, "로그인"), row("ChatGPT", null, "로그인")]); eq(r.empty.blue, 1); eq(r.empty.all, ["내 계정"]); });
  T("A4 ★ 첫 로그인 — 중앙 컴퓨터에 로그인하고, 워크스페이스 계정이 하나도 없으면 승격할지 묻는다(누르기 전에는 부르지 않는다)", () => {
    eq(r.central.page, "https://claude.example.test/login"); eq(r.central.b0.inputs, ["로그인 후 나온 코드"]); eq(r.central.b1.bs, ["나만 쓰기", "승격"]); assert.ok(r.central.b1.t.startsWith("이 Claude를 워크스페이스 계정으로도 쓸까요?") && r.central.b1.t.includes(TERMS), r.central.b1.t);
    eq(r.central.calls.map((c) => c.split(" ")[0]), ["/me/ai-login/start", "/me/ai-login/cancel", AC + "/share"]); assert.ok(!r.central.calls[0].includes("headless")); eq(r.central.before, 2); eq(r.central.rows[0], row("Claude", "사용 중 · 워크스페이스 계정", "관리")); eq(r.central.open, false);
  });
  T("A5 [나만 쓰기]면 아무것도 바꾸지 않는다 · 이미 워크스페이스 계정이 있으면 묻지 않는다", () => { eq(r.onlyMe, { calls: [], open: false }); eq(r.notFirst.open, false); eq(r.notFirst.rows[0], row("Claude", "사용 중", "관리")); });
  T("A6 ★ 계정 추가 — 서버가 준 id 하나로 끝까지 가고, 마치면 이름을 묻는다. 마친 로그인을 지우지 않는다", () => {
    eq(r.add.choose.bs, ["취소", "Claude", "ChatGPT"]); eq(r.add.b.inputs, ["로그인 후 나온 코드"]); eq(r.add.named.bs, ["이름 저장", "나중에"]); eq(r.add.names.slice(0, 4), ["Claude", "ChatGPT", "예비 Max", "영업팀"]); eq(r.add.open, false);
    eq(r.add.calls, [`${AC}/login/start {"harness":"claude","restart":false,"provider":"anthropic"}`, `${AC}/login/paste {"harness":"claude","code":"the-code","provider":"anthropic","id":"${B}"}`, `${AC}/login/cancel {"harness":"claude","provider":"anthropic","id":"${B}"}`, `${AC}/rename {"id":"${B}","name":"영업팀"}`]);
  });
  T("A7 추가한 것이 첫 계정이면 승격부터 묻고, 이어서 이름을 묻는다", () => { eq(r.addFirst.a.bs, ["나만 쓰기", "승격"]); eq(r.addFirst.b.bs, ["이름 저장", "나중에"]); });
  T("A8 ★ 하다 그만두면 서버의 로그인도 멈추고 자리까지 지운다", () => { eq(r.quit.calls.at(-1), `${AC}/login/cancel {"harness":"claude","provider":"anthropic","id":"${B}","fresh":true}`); eq(r.quit.calls.length, 2); eq(r.quit.open, false); eq(r.quit.n, 4); });
  T("A9 로그인을 대신 돌릴 수 없는 서버면 직접 받는다", () => { assert.match(r.token.b.t, /codex login.*auth\.json/); eq(r.token.calls, [`${AC}/login/token {"id":"${B.replace("anthropic", "openai")}","token":"{}"}`]); });
  T("A10 순서 — 바뀐 차례를 통째로 보내고, 쓰는 것도 따라 바뀐다", () => { eq(r.order.calls, [`${AC}/order {"list":"mine","ids":["${G}","${C}","${X}"]}`]); eq(r.order.rows.slice(0, 2), [["ChatGPT", "사용 중"], ["Claude", "리브에 할당"]]); eq(r.order.focus, "menu:a:" + G); });
  T("A11 ★ 할당 — 모델이 맞고 아직 할당하지 않은 에이전트만 고르고, 약관을 말한 뒤에 부른다", () => { eq(r.assign.b.options, ["라온"]); assert.ok(r.assign.b.t.includes("누가 시킨 일이든 이 에이전트가 내 한도를 쓰며, " + TERMS), r.assign.b.t); eq(r.assign.before, 0); eq(r.assign.calls, [`${AC}/assign {"id":"${C}","agent":"raon"}`]); eq(r.assign.st, "사용 중 · 리브 · 라온에 할당"); assert.ok(r.assign.o <= 0); eq(r.unassign.calls, [`${AC}/unassign {"id":"${C}","agent":"liv"}`]); eq(r.unassign.st, "사용 중 · 라온에 할당"); });
  T("A12 ★ 승격 — 약관을 말한 뒤에 부르고, 취소하면 부르지 않는다. 거둘 때는 다른 사람의 일이 멈춘다고 말한다", () => {
    const p = r.promote; assert.ok(p.b.t.startsWith("내 ChatGPT를 워크스페이스 계정으로 승격할까요?모든 에이전트가 내 한도를 쓰며, ChatGPT 약관은"), p.b.t); eq([p.before, p.kept], [0, 0]); assert.ok(p.m.includes("워크스페이스 계정에서 빼기") && !p.m.includes("워크스페이스 계정으로 승격")); assert.match(p.undo.t, /다른 사람의 일이 멈춥니다/); eq(p.calls, [`${AC}/share {"id":"${G}"}`, `${AC}/unshare {"id":"${G}"}`]);
  });
  T("A13 ★ 로그아웃 — 무엇이 풀리는지 말하고, 할당 · 승격 · 중앙 로그인 · 따로 연결한 것을 모두 지운다", () => {
    const o = r.logout; assert.match(o.b.t, /리브에 할당한 것과 워크스페이스 계정으로 승격한 것도 풀립니다\. 이 계정으로 하던 세션과 자료 정리도 멈춥니다/); eq(o.before, 0);
    eq(o.calls, [`${AC}/unassign {"id":"${C}","agent":"liv"}`, `${AC}/unshare {"id":"${C}"}`, '/me/ai-accounts/logout {"harness":"claude"}', '/me/credential/delete {"kind":"claude_oauth","scope_key":""}']);
    eq(r.logout2.one, [`${AC}/remove {"id":"${X}"}`], "더한 계정은 그것만"); eq(r.logout2.plain, ['/me/ai-accounts/logout {"harness":"claude"}'], "따로 연결한 것이 없으면 중앙 로그인만");
  });
  T("A13b ★ 따로 연결해 둔 것이 있는지 읽지 못했으면 아무것도 지우지 않는다 — 모른 채 지우면 남은 것으로 계속 돈다. 다시 누르면 모두 지운다", () => {
    const o = r.logout3; eq(o.down, []); eq(o.left, true); eq(o.then, ['/me/ai-accounts/logout {"harness":"claude"}', '/me/credential/delete {"kind":"claude_oauth","scope_key":""}']);
  });
  T("A14 로그인 만료 — [다시 로그인] · 중앙의 것은 중앙으로, 더한 것은 그 id 로. 그만둬도 있던 계정은 지우지 않는다", () => {
    const [c, x] = r.again; eq(c.r, row("Claude", "로그인 만료", "다시 로그인", "관리")); eq(c.bl, 1); assert.ok(!c.m.includes("에이전트에 할당") && !c.m.includes("워크스페이스 계정으로 승격") && !c.m.includes("계정 바꾸기")); eq(c.c, ['/me/ai-login/start {"harness":"claude","restart":true}']);
    eq(x.c, [`${AC}/login/start {"harness":"claude","restart":false,"provider":"anthropic","id":"${X}"}`]); eq(x.end, [`${AC}/login/cancel {"harness":"claude","provider":"anthropic","id":"${X}"}`]);
  });
  T("A15 승격 · 할당한 뒤 계정이 바뀌었으면 다시 누르게 한다", () => { eq(r.moved.r[0], row("Claude", "계정이 바뀜 · 다시 승격 필요", "다시 승격", "관리")); eq(r.moved.r[1], row("ChatGPT", "계정이 바뀜 · 지피에 다시 할당 필요", "다시 할당", "관리")); eq(r.moved.b.options, ["지피"]); });
  T("A16 워크스페이스 계정(관리자) — 누구의 어느 AI · 키의 하루 한도 · 차례", () => {
    eq(r.ws.all, ["워크스페이스 계정", "팀 워크스페이스 관리", "자동 실행 업무"]); eq(r.ws.rows.slice(0, 2), [row("상민님의 Claude", "사용 중", "관리"), row("API 키", null, "관리")]); eq(r.ws.subs, ["1순위", "2순위 · 앱마다 하루 500만 토큰까지"]); eq(r.ws.m, [["순서 내리기", "목록에서 빼기"], ["순서 올리기", "키 바꾸기", "키 지우기"]]); eq(r.ws.foot, ["내 계정 승격"]);
    eq(r.wsOrder.calls, [`${AC}/order {"list":"workspace","ids":["key:anthropic:workspace","login:anthropic:sm"]}`]); eq(r.wsOrder.rows.slice(0, 2), [["API 키", "사용 중"], ["상민님의 Claude", null]]);
    assert.match(r.wsDrop.b.t, /상민님의 Claude를 워크스페이스 계정에서 뺄까요\?.*다른 사람의 일이 멈춥니다/); eq(r.wsDrop.calls, [`${AC}/unshare {"id":"login:anthropic:sm"}`]); eq(r.wsDrop.rows[0], "API 키");
  });
  T("A17 [내 계정 승격] — 여럿이면 고르고, 여기서도 약관을 말한다", () => { eq(r.wsAdd.b.bs, ["취소", "내 Claude", "내 ChatGPT"]); assert.match(r.wsAdd.c.t, /ChatGPT 약관/); eq(r.wsAdd.calls, [`${AC}/share {"id":"${G}"}`]); eq(r.wsAdd.rows.slice(0, 3), ["상민님의 Claude", "API 키", "원준님의 ChatGPT"]); });
  T("A18 API 키 — 하나도 없으면 말하고, 넣은 값만 보낸다. 바꿀 때는 적혀 있던 이름과 덧붙은 값을 지키고, 값은 화면에 보이지 않는다", () => {
    eq(r.key.empty, [row("워크스페이스 계정 없음", null)]); eq(r.key.foot, ["내 계정 승격", "API 키 추가"]); eq(r.key.kind, "password"); eq(r.key.calls, ['/org/credential {"kind":"anthropic_api_key","scope_key":"","secret":"sk-ant-1"}']);
    eq(r.key.change, ['/org/credential {"kind":"anthropic_api_key","scope_key":"","secret":"sk-ant-2","label":"회사 키","meta":{"workspace_id":"wrkspc_1"}}']);
  });
  T("A22 관리 권한이 없는 로그인(데스크톱 앱) — 차례만 고친다. 키를 넣고 지우는 단추는 없다", () => eq(r.wsApp, { foot: ["내 계정 승격"], m: ["순서 올리기"] }));
  T("A19 ★ 구성원 — 워크스페이스 쪽은 이름만 흐리게, 누를 것이 없다. 자동 실행 업무도 쓰지 않는 사람에게는 없다", () => { eq(r.wsMember, { rows: [row("상민님의 Claude", null), row("API 키", null)], btns: 0, off: true, h: "워크스페이스 계정관리자만", all: ["워크스페이스 계정관리자만", "팀 워크스페이스 관리관리자만"], dim: true }); });
  T("A20 한쪽을 못 읽어도 나머지는 보인다", () => { assert.match(r.aiDown.a, /불러오지 못했습니다/); eq(r.aiDown.dev, 2); assert.match(r.aiDown.b, /불러오지 못했습니다/); eq(r.aiDown.rest, 2); });
  T("A23 AI 가 쓰는 칸이라 서버가 거절하면 권한 탓을 하지 않고 어디서 여는지 말한다", () => { for (const t of [r.aiHuman.a, r.aiHuman.b]) { assert.match(t, /라이블리 앱/); assert.doesNotMatch(t, /권한|memory/); } eq(r.aiHuman.dev, 2); });
  T("A24 까닭이 없는 403 은 전처럼 권한이 없다고 말한다", () => { for (const t of [r.aiScope.a, r.aiScope.b]) assert.match(t, /권한\(memory\)이 없습니다/); });
  T("A21 구성원마다 홈이 없는 서버 — 거기 로그인은 모두의 것이라 내 계정으로 따로 로그인하고, 중앙 컴퓨터는 아래에 보인다", () => { eq(r.oneHome.pcs, ["아이맥", "사무실 맥미니", "중앙 컴퓨터"]); assert.match(r.oneHome.c[0], /^\/ai\/accounts\/login\/start /); eq(r.oneHome.dev.map((x) => x.n), ["Claude", "ChatGPT"]); });
  T("P5 관리자 — 두 묶음 이름이 탭 이름과 같다", () => {
    eq(r.admin.rows, [{ h: "팀 워크스페이스 관리", rows: [row("원준님의 Claude", "사용 중")] }, { h: "자동 실행 업무", rows: [row("Claude", "사용 중", "관리"), row("ChatGPT", null, "관리")] }]);
    eq(r.admin.sw, "한도 초과 시 ChatGPT 사용"); eq(r.admin.dim, 0);
  });
  T("P6 기본으로 쓰기 — 기본이 앞줄로 오고 스위치가 다른 AI 를 말한다", () => { eq(r.def.m, ["기본으로 쓰기", "계정 바꾸기", "연결 끊기"]); eq(r.def.calls, ['/me/headless/prefs {"default":"codex"}']); eq(r.def.rows.map((x) => x.n), ["ChatGPT", "Claude"]); eq(r.def.sw, "한도 초과 시 Claude 사용"); });
  T("P7 스위치", () => { eq(r.fall.calls, ['/me/headless/prefs {"fallback":false}']); eq(r.fall.on, "false"); eq(r.fall.focus, "fall"); });
  T("P8 연결 끊기 — 팀 작업에 쓰던 마지막 계정이면 더 쓰지 않는다고 말하고, 하나뿐이면 스위치가 없다", () => { assert.match(r.cut.ask, /팀 워크스페이스 관리에 이 계정을 더 쓰지 않습니다/); eq(r.cut.calls, ['/me/credential/delete {"kind":"claude_oauth","scope_key":""}']); eq(r.cut.sw, 0); });
  T("P9 한도 초과 — 풀리는 때와 [계정 바꾸기]", () => { eq(r.limit.rows[1].rows, [row("Claude", "한도 초과 · 12월 24일 오전 9시에 풀림", "계정 바꾸기", "관리"), row("ChatGPT", "사용 중", "관리")]); eq(r.limit.rows[0].rows[0].st, "한도 초과"); });
  T("P10 로그인 만료 — [다시 연결]", () => { eq(r.expired.rows[0], row("Claude", "로그인 만료", "다시 연결", "관리")); eq(r.expired.blue, 1); });
  T("P11 아무것도 없음 — 자동 실행 업무의 칸은 [정하기]를 누를 때 열린다 · 파란 단추 하나 · 팀은 연결부터", () => { eq(r.none.before, ["팀 워크스페이스 관리"]); eq(r.none.r[1].rows, [row("Claude", null, "연결"), row("ChatGPT", null, "연결")]); eq(r.none.b, 1); eq(r.none.r[0].rows, [row("정하지 않음", null, "정하기")]); eq(r.none.calls, []); eq(r.none.ask, 0); });
  T("P12 중앙 로그인을 빌려 쓰는 중", () => eq(r.via[0], row("Claude", "중앙 컴퓨터 로그인으로 사용 중", "연결")));
  T("P13 팀 계정 바꾸기 — 약관을 말하고 replace 를 부른다", () => { eq(r.replace.r, [row("상민님의 Claude", "사용 중", "바꾸기")]); assert.match(r.replace.ask, /Claude 약관/); eq(r.replace.calls, ["/me/headless/runner/replace {}"]); });
  T("P14 관리 권한 없는 로그인 — 정해진 자리는 못 바꾸고 빈 자리만 채운다", () => { eq(r.app.kept, [row("상민님의 Claude", "사용 중")]); eq(r.app.calls, ["/me/headless/runner {}"]); });
  T("P15 구성원 — 이름은 둘 다, 팀 쪽은 흐리고 누를 것이 없다", () => {
    eq(r.member.tab, "워크스페이스 계정"); eq(r.member.dim, "워크스페이스 계정"); eq(r.member.btns, 0); eq(r.member.bg, true);
    eq(r.member.rows[0], { h: "팀 워크스페이스 관리관리자만", rows: [row("상민님의 Claude", null)] }); eq(r.member.rows[1].rows[0], row("Claude", "사용 중", "관리"));
  });
  T("P16 Escape 는 메뉴만 닫는다", () => eq(r.keys, { openN: 1, after: 0, modal: true, focus: "menu:w:claude" }));
  T("P17 한쪽을 못 읽어도 다른 쪽은 보인다", () => { assert.match(r.down.a, /컴퓨터를 불러오지 못했습니다/); eq(r.down.mine, 4); eq(r.down.work, 2); });
  T("P18 풀리는 때 글", () => eq(r.time, ["한도 초과", "한도 초과", "한도 초과 · 오늘 오전 12시에 풀림", "한도 초과 · 12월 25일 오후 12시 30분에 풀림"]));
  T("P19 옆으로 넘치지 않고 13px 보다 작은 글이 없다", () => { for (const k of ["mine", "empty", "ws", "admin", "limit", "member"]) assert.ok(r[k].over <= 0, `${k} 넘침 ${r[k].over}`); eq([...r.mine.small, ...r.ws.small, ...r.admin.small], []); for (const k of ["mine", "ws", "admin"]) assert.ok(r[k].blue <= 1, k); });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
