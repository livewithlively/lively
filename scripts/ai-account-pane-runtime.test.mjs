// #6657 · #6745 · #6830 — [환경설정 ▸ AI 계정] 을 실제 크롬에서 돌린다(진짜 설정 창 · 가짜 서버).
//  무엇을 지키나: 내 계정과 워크스페이스 계정이 갈려 보이고, 구성원에게 워크스페이스 쪽은 이름만 보이며(누를 것 없음), 할당 · 승격 전에는 약관을 한 번 말하고,
//  상태마다 단추가 맞고, 누르면 맞는 서버 길을 부른다. 하다 만 로그인은 흔적을 남기지 않는다.
//  (#6830) 예전에 «자동 실행 업무» 칸에서 따로 연결해 둔 로그인은 «내 계정» 의 줄로 쓰인다 — 그 줄의 단추는 그 로그인만 바꾸고, 중앙 컴퓨터의 로그인은 건드리지 않는다.
// 실행: npm run build && node scripts/ai-account-pane-runtime.test.mjs      (SHOT=<폴더> 를 주면 장면마다 페이지를 남긴다)
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const CSS = ["01-base.css", "02-shell.css", "03-components.css", "06-learn.css", "13-projects.css", "40-v2.css", "46-v2-me.css", "57-settings-ui.css", "90-dark.css"].map((f) => path.join(ROOT, "public/styles", f));
const bundle = buildSync({
  stdin: { contents: "import { openMeModal } from './web/v2/me-modal.ts'; import { state } from './web/core.ts'; import * as view from './web/lib/ai-account-pane-view.ts'; export { openMeModal, state, view };", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "AI", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

function PAGE_SETUP() {
  window.J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  window.calls = []; window.gets = 0;
  const use = (state, until, via) => ({ state, until: until || null, via_login: !!via });
  window.use = use;
  /** 올해 1월 며칠 — 해가 바뀌어도 화면의 글이 같다. */
  const JAN = (d) => new Date(new Date().getFullYear(), 0, d, 12).toISOString();
  window.base = () => ({
    accounts: [
      { key: "claude", label: "Claude Code", installed: true, loggedIn: true, canLogout: true, scope: "isolated" },
      { key: "codex", label: "Codex", installed: true, loggedIn: false, scope: "isolated" },
      { key: "gemini", label: "Gemini", installed: true, loggedIn: false }, { key: "grok", label: "Grok", installed: true, loggedIn: true }],
    devices: [
      { id: "imac", name: "아이맥", online: true, harnesses: ["claude", "codex"], logins: { claude: true, codex: false }, remoteAi: true, mine: true },
      { id: "mini", name: "사무실 맥미니", online: false, harnesses: ["claude", "codex"], logins: { claude: true, codex: true }, mine: true }],
    work: {
      harnesses: [{ key: "claude", label: "Claude", kind: "claude_oauth", connected_at: JAN(2) }, { key: "codex", label: "ChatGPT", kind: "codex_auth", connected_at: JAN(3) }],
      mine: { ai: { claude: use("ok"), codex: use("ok") }, default: "claude", fallback: true, using: "claude", spares: [SM] },
      team: [{ member: "me", name: "원준", is_me: true, key: "claude", partial: false, spares: [SM], ...use("ok") }],
      runner: { member: "me", name: "원준", source: "db", is_me: true },
      is_admin: true, can_change_runner: true, session_login_allowed: true, separate_login: null,
    },
    ai: {
      mine: [acc("anthropic", "me", { agents: [{ key: "liv", name: "리브" }] }), acc("openai", "me"), acc("anthropic", X1, { name: "예비 Max", primary: false, via: undefined, state: "limit", until: new Date(2099, 11, 24, 9).toISOString() })],
      workspace: [acc("anthropic", "sm", { owner: "sm", owner_name: "상민", shared: true }), { ...acc("anthropic", "workspace"), id: "key:anthropic:workspace", kind: "key", owner: null, owner_name: null, primary: false }],
      is_admin: true, first: false, daily_tokens: 5000000,
      agents: [{ key: "liv", name: "리브", provider: "anthropic" }, { key: "raon", name: "라온", provider: "anthropic" }, { key: "gpt", name: "지피", provider: "openai" }],
    }, mode: "page", stored: false, central: null, creds: [{ kind: "anthropic_api_key", scope_key: "", label: "회사 키", meta: { workspace_id: "wrkspc_1" } }],
  });
  window.X1 = "own-claude-00000000000000a1"; window.SM = "login:anthropic:sm";
  window.acc = (provider, id, o) => ({ id: `login:${provider}:${id}`, kind: "login", provider, owner: "me", owner_name: "원준", name: null, primary: true, via: "home", state: "ready", until: null, agents: [], shared: false, ...o });
  const AC = "/api/ui/ai/accounts";
  window.srv = window.base();
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href), p = u.pathname, post = init && init.method === "POST";
    if (post) window.calls.push(p.replace("/api/ui", "") + " " + String(init.body || ""));
    if (p === "/api/ui/me/ai-accounts") return window.srv.down ? J({ error: "x" }, 503) : J({ accounts: window.srv.accounts, devices: window.srv.devices });
    if (p === "/api/ui/me/ai-accounts/identity") return J({ identity: window.srv.noMail ? null : (u.searchParams.get("stored") === "true" ? "kept-" : "") + u.searchParams.get("ai") + "@example.test" });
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
    if (p === "/api/ui/me/headless/prefs") { const b = JSON.parse(init.body); Object.assign(window.srv.work.mine, b); return J({ ok: true }); }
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
  /** 자료 정리 담당 — 계정 목록이 아닌 묶음. */
  window.rows = () => sections().filter((x) => !/^워크스페이스 계정|^내 /.test(x.h));
  window.menuOf = (id) => pane().querySelector(`[data-f="menu:${id}"]`);
  window.box = () => { const b = pane().querySelector(".v2ac-sub"); return b && { t: txt(b), bs: $$("button", b).filter((x) => !x.hidden).map(txt), inputs: $$("input, textarea", b).map((x) => x.placeholder), options: $$("option", b).map(txt) }; };
  /** 펼친 칸이 어디에 붙어 있나 — 바로 위의 줄(이름과 덧붙은 말), 위아래 빈틈(px), 창 밖으로 나간 길이. */
  window.boxAt = () => {
    const b = pane().querySelector(".v2ac-sub"), li = b.parentElement, up = b.previousElementSibling, r = b.getBoundingClientRect(), o = li.getBoundingClientRect(), v = (document.querySelector(".v2me-cont") || pane()).getBoundingClientRect();
    return { who: up && [txt(up.querySelector("b")), txt(up.querySelector(".v2ac-ml"))], top: Math.round(r.top - (up ? up.getBoundingClientRect().bottom : o.top + parseFloat(getComputedStyle(li).borderTopWidth))), bottom: Math.round((li.nextElementSibling ? li.nextElementSibling.getBoundingClientRect().top : li.closest(".v2ac-bx").getBoundingClientRect().bottom - 1) - r.bottom), out: Math.max(0, Math.round(r.bottom - v.bottom)) };
  };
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
  await step("lentpc", async () => { await scene((s) => { s.devices = [{ id: "guest-1", hostNode: "mac", name: "내 맥 (격리)", online: true, harnesses: ["claude", "codex"], logins: { claude: true, codex: false }, lent: ["claude"], remoteAi: true, mine: true }]; }); const rows = rowsOf("내 컴퓨터의 로그인"), sub = txt(sec("내 컴퓨터의 로그인").querySelector("li .v2ac-ml")), m = await pickMenu("guest-1:claude"); return { rows, sub, m, guide: txt(sec("내 컴퓨터").querySelector(".v2ac-guide")) }; });
  const none = (s) => { s.ai.mine = []; s.accounts[0].loggedIn = false; };
  await step("empty", async () => { await scene((s) => { none(s); s.devices = []; }); return { ...look(), all: sections().map((x) => x.h) }; });
  const joins = (s) => { s.central = { n: 0, done: () => { s.ai.mine = [acc("anthropic", "me")]; } }; };
  await step("central", async () => { await scene((s) => { none(s); joins(s); s.ai.first = true; s.ai.workspace = []; }); byText("로그인", sec("내 계정")).click(); await sleep(300); const b0 = box(), page = byText("로그인 페이지 열기").getAttribute("href"); await sleep(4600); const b1 = box(), before = calls.length; await press("승격"); return { b0, page, b1, before, calls: [...calls], rows: rowsOf("내 계정"), open: !!box() }; });
  await step("onlyMe", async () => { await scene((s) => { none(s); joins(s); s.ai.first = true; }); byText("로그인", sec("내 계정")).click(); await sleep(5000); calls.length = 0; await press("나만 쓰기"); return { calls: [...calls], open: !!box() }; });
  await step("notFirst", async () => { await scene((s) => { none(s); joins(s); }); byText("로그인", sec("내 계정")).click(); await sleep(5000); return { open: !!box(), rows: rowsOf("내 계정") }; });
  await step("add", async () => { await scene(); byText("계정 추가").click(); await sleep(50); const choose = box(), at = [boxAt()]; calls.length = 0; await press("Claude"); const b = box(); at.push(boxAt()); pane().querySelector(".v2ac-sub input").value = "the-code"; await press("연결", 2700); const named = box(); pane().querySelector(".v2ac-sub input").value = "영업팀"; await press("이름 저장"); return { choose, b, at, named, calls: [...calls], names: rowsOf("내 계정").map((x) => x.n), open: !!box() }; });
  await step("addFirst", async () => { await scene((s) => { s.ai.first = true; s.ai.workspace = []; }); byText("계정 추가").click(); await sleep(50); await press("Claude"); pane().querySelector(".v2ac-sub input").value = "c"; await press("연결", 2700); const a = box(); await press("나만 쓰기"); return { a, b: box() }; });
  await step("quit", async () => { await scene(); byText("계정 추가").click(); await sleep(50); calls.length = 0; await press("Claude"); await press("취소"); return { calls: [...calls], open: !!box(), n: rowsOf("내 계정").length }; });
  await step("token", async () => { await scene((s) => { s.mode = "token"; }); byText("계정 추가").click(); await sleep(50); calls.length = 0; await press("ChatGPT"); const b = box(); pane().querySelector(".v2ac-sub textarea").value = " {} "; await press("연결"); return { b, calls: calls.filter((c) => /token|cancel/.test(c)) }; });
  await step("order", async () => { await scene(); calls.length = 0; await pickMenu("a:" + G, "순서 올리기"); await sleep(200); return { calls: [...calls], rows: rowsOf("내 계정").map((x) => [x.n, x.st]), focus: document.activeElement.dataset.f }; });
  await step("assign", async () => { await scene(); await pickMenu("a:" + C, "에이전트에 할당"); const b = box(), before = calls.length, o = over(); await press("할당"); return { b, before, o, calls: [...calls], st: rowsOf("내 계정")[0].st }; });
  await step("unassign", async () => { calls.length = 0; await pickMenu("a:" + C, "리브 할당 해제"); await sleep(200); return { calls: [...calls], st: rowsOf("내 계정")[0].st }; });
  await step("promote", async () => { await scene(); await pickMenu("a:" + G, "워크스페이스 계정으로 승격"); const b = box(), at = boxAt(), before = calls.length; await press("취소"); const kept = calls.length; await pickMenu("a:" + G, "워크스페이스 계정으로 승격"); await press("승격"); const m = await pickMenu("a:" + G, "워크스페이스 계정에서 빼기"), undo = box(); await press("빼기"); return { b, at, before, kept, m, undo, calls: [...calls] }; });
  await step("logout", async () => { await scene((s) => { s.ai.mine[0].shared = true; }); await pickMenu("a:" + C, "로그아웃"); const b = box(), before = calls.length; await press("로그아웃", 400); return { b, before, calls: [...calls] }; });
  await step("logout2", async () => { await scene(); await pickMenu("a:" + E1, "로그아웃"); const b = box(); await press("로그아웃"); const one = [...calls]; await scene((s) => { s.work.mine.ai.claude = use("none"); s.ai.mine[0].agents = []; }); await pickMenu("a:" + C, "로그아웃"); await press("로그아웃", 400); return { b, one, plain: [...calls] }; });
  await step("logout3", async () => { await scene((s) => { s.workDown = true; s.ai.mine[0].agents = []; }); await pickMenu("a:" + C, "로그아웃"); await press("로그아웃", 300); const down = [...calls], left = !!box(); window.srv.workDown = false; await press("로그아웃", 500); return { down, left, then: [...calls] }; });
  await step("again", async () => { const go = async (at, k) => { await scene((s) => { s.ai.mine[at].state = "login"; }); const r = rowsOf("내 계정")[at], bl = blue(), m = await pickMenu("a:" + [C, G, E1][at]); document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); calls.length = 0; byText("다시 로그인").click(); await sleep(200); const c = [...calls]; await press("취소"); return { r, bl, m, c, end: calls.slice(c.length) }; }; return [await go(0), await go(2)]; });
  await step("moved", async () => { await scene((s) => { Object.assign(s.ai.mine[0], { shared: true, shared_changed: true }); s.ai.mine[1].agents = [{ key: "gpt", name: "지피", changed: true }]; }); const r = rowsOf("내 계정"); byText("다시 할당").click(); await sleep(50); const b = box(); return { r, b }; });
  await step("ws", async () => { await scene(null, "workspace"); const m = [await pickMenu("w:login:anthropic:sm"), await pickMenu("w:key:anthropic:workspace")]; document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); await sleep(50); return { rows: rowsOf("워크스페이스 계정"), subs: subs("워크스페이스 계정"), m, foot: $$(".v2ac-ft button", sec("워크스페이스 계정")).map(txt), over: over(), small: small(), blue: blue(), all: sections().map((x) => x.h) }; });
  await step("wsApp", async () => { AI.state.me.scopes = ["memory"]; await scene((s) => { s.ai.workspace = s.ai.workspace.slice(0, 1); }, "workspace"); const foot = $$(".v2ac-ft button", sec("워크스페이스 계정")).map(txt); await scene(null, "workspace"); const m = await pickMenu("w:key:anthropic:workspace"); AI.state.me.scopes = ["admin"]; await scene(null, "workspace"); return { foot, m }; });
  await step("wsOrder", async () => { calls.length = 0; await pickMenu("w:key:anthropic:workspace", "순서 올리기"); await sleep(200); return { calls: [...calls], rows: rowsOf("워크스페이스 계정").map((x) => [x.n, x.st]) }; });
  await step("wsDrop", async () => { await scene(null, "workspace"); await pickMenu("w:login:anthropic:sm", "목록에서 빼기"); const b = box(); await press("빼기"); return { b, calls: [...calls], rows: rowsOf("워크스페이스 계정").map((x) => x.n) }; });
  await step("wsAdd", async () => { await scene(null, "workspace"); byText("내 계정 승격").click(); await sleep(50); const b = box(), at = [boxAt()]; await press("내 ChatGPT"); const c = box(); at.push(boxAt()); await press("승격"); return { b, c, at, calls: [...calls], rows: rowsOf("워크스페이스 계정").map((x) => x.n) }; });
  await step("key", async () => { await scene((s) => { s.ai.workspace = []; s.ai.mine = s.ai.mine.slice(0, 1); }, "workspace"); const r = { empty: rowsOf("워크스페이스 계정"), foot: $$(".v2ac-ft button", sec("워크스페이스 계정")).map(txt) }; byText("API 키 추가").click(); await sleep(50); r.b = box(); r.at = boxAt(); r.kind = pane().querySelector(".v2ac-sub input").type; pane().querySelector(".v2ac-sub input").value = " sk-ant-1 "; await press("추가"); r.calls = [...calls]; await scene(null, "workspace"); await pickMenu("w:key:anthropic:workspace", "키 바꾸기"); pane().querySelector(".v2ac-sub input").value = "sk-ant-2"; await press("바꾸기"); r.change = [...calls]; return r; });
  await step("wsMember", async () => { await scene((s) => { s.ai.is_admin = false; s.work.is_admin = false; s.work.can_change_runner = false; s.work.runner = { member: null, name: null, source: "db", is_me: false }; s.work.team = [{ name: "상민", is_me: false, key: "claude", partial: false }]; s.work.mine.ai = { claude: use("ok", null, true), codex: use("none") }; s.ai.workspace = s.ai.workspace.map(({ kind, provider, owner_name, name }) => ({ kind, provider, owner_name, name })); }, "workspace"); const w = sec("워크스페이스 계정"); return { rows: rowsOf("워크스페이스 계정"), btns: $$("button", w).length, off: w.classList.contains("off"), h: txt(w.querySelector("h4")), all: sections().map((x) => x.h), dim: !!pane().querySelector(".v2ac-tabs .off") }; });
  await step("aiDown", async () => { await scene((s) => { s.aiDown = true; }); const a = txt(sec("내 계정")), dev = rowsOf("내 컴퓨터").length; $$(".v2ac-tabs button")[1].click(); await sleep(50); return { a, dev, b: txt(sec("워크스페이스 계정")), rest: rows().length }; });
  await step("aiHuman", async () => { await scene((s) => { s.aiHuman = true; }); const a = txt(sec("내 계정")), dev = rowsOf("내 컴퓨터").length; $$(".v2ac-tabs button")[1].click(); await sleep(50); return { a, dev, b: txt(sec("워크스페이스 계정")), rest: rows().length }; });
  await step("aiScope", async () => { await scene((s) => { s.aiScope = true; }); const a = txt(sec("내 계정")), dev = rowsOf("내 컴퓨터").length; $$(".v2ac-tabs button")[1].click(); await sleep(50); return { a, dev, b: txt(sec("워크스페이스 계정")), rest: rows().length }; });
  await step("oneHome", async () => { await scene((s) => { for (const a of s.accounts) a.scope = "shared"; s.ai.mine = []; }); const pcs = $$(".v2ac-pcs button").map(txt); calls.length = 0; byText("로그인", sec("내 계정")).click(); await sleep(200); const c = [...calls]; await press("취소"); byText("중앙 컴퓨터").click(); await sleep(80); return { pcs, c, dev: rowsOf("내 컴퓨터") }; });
  await step("admin", async () => { await scene(null, "workspace"); const old = /자동 실행 업무|팀 워크스페이스 관리/, a = old.test(pane().textContent), r = { rows: rows(), over: over(), small: small(), sw: $$(".v2ac-swr").length, blue: blue(), dim: $$(".v2ac-sec.off, .v2ac-tabs .off").length }; $$(".v2ac-tabs button")[0].click(); await sleep(50); return { ...r, old: a || old.test(pane().textContent), adv: $$(".v2ac-adv .st-rn", document).map(txt) }; });
  //  «내 계정» 이 따로 연결해 둔 로그인을 쓰는 사람 — Claude 는 중앙에도 로그인이 있고, ChatGPT 는 중앙에 없다.
  const kept = (s) => { s.ai.mine[0].via = "stored"; s.ai.mine[1].via = "stored"; };
  await step("stored", async () => { await scene(kept); const r = { subs: subs("내 계정"), m: [await pickMenu("a:" + C), await pickMenu("a:" + G)] }; document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); await pickMenu("a:" + C, "계정 바꾸기"); await sleep(200); r.change = [...calls]; await scene((s) => { kept(s); s.ai.mine[1].state = "login"; }); byText("다시 로그인").click(); await sleep(200); r.again = [...calls]; await scene((s) => { kept(s); s.noMail = true; }); r.noMail = subs("내 계정"); await scene((s) => { kept(s); s.workDown = true; }); r.down = subs("내 계정"); return r; });
  await step("toCentral", async () => { const MOVE = "중앙 컴퓨터의 로그인으로 바꾸기"; await scene((s) => { kept(s); s.ai.mine[0].shared = true; }); await pickMenu("a:" + C, MOVE); const b = box(), before = calls.length; await press("바꾸기", 400); const one = [...calls], open = !!box(); await scene((s) => { kept(s); s.ai.mine[0].agents = []; }); await pickMenu("a:" + C, MOVE); const plain = box().t; await scene((s) => { kept(s); s.workDown = true; }); const down = await pickMenu("a:" + C); await scene((s) => { kept(s); s.accounts[0].loggedIn = null; }); return { b, before, one, open, plain, down, unsure: await pickMenu("a:" + C) }; });
  await step("ended", async () => { await scene((s) => { s.ai.mine[0].state = "plan"; s.ai.workspace[0].state = "plan"; }); const mine = rowsOf("내 계정")[0], bl = blue(), m = await pickMenu("a:" + C); document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); await scene((s) => { s.ai.workspace[0].state = "plan"; s.ai.workspace.push(acc("openai", "me", { shared: true })); }, "workspace"); return { mine, bl, m, ws: rowsOf("워크스페이스 계정").slice(0, 3), over: over() }; });
  const off = (state, needed) => (s) => { s.work.session_login_allowed = false; s.work.separate_login = { state, needed }; s.work.mine.spares = []; }, OWN = "자료 정리용 로그인", ownRow = () => (rowsOf("내 계정") || []).find((x) => x.n === OWN) || null;
  await step("separate", async () => { const r = {}, see = async (k, edit) => { await scene(edit); r[k] = ownRow(); };
    await see("allowed"); await see("none", off("none", true)); r.rows = rowsOf("내 계정").map((x) => x.n); r.over = over(); r.small = small(); r.blue = blue();
    byText("로그인", $$("li", sec("내 계정")).find((l) => txt(l.querySelector("b")) === OWN)).click(); await sleep(50); r.choose = box(); r.before = [...calls]; await press("ChatGPT"); r.calls = [...calls]; r.b = box(); await press("취소"); r.left = calls.slice(r.calls.length); r.focus = document.activeElement.dataset.f;
    await see("expired", off("expired", true)); await see("plan", off("plan", true)); await see("notMine", off("none", false)); await see("covered", (s) => { off("none", true)(s); s.work.mine.spares = [SM]; }); await see("coveredOut", (s) => { off("none", true)(s); s.work.mine.spares = [SM]; s.ai.workspace[0].state = "limit"; });
    await see("down", (s) => { off("none", true)(s); s.workDown = true; }); await see("old", (s) => { off("none", true)(s); delete s.work.separate_login; }); return r; });
  await step("offMenu", async () => { await scene((s) => { kept(s); s.work.session_login_allowed = false; }); return pickMenu("a:" + C); });
  const SW = () => pane().querySelector('[data-f="fall"]'), noFall = (s) => { s.work.mine.fallback = false; };
  await step("fall", async () => { await scene(noFall); const r = { label: txt(pane().querySelector(".v2ac-swr")), on: SW().getAttribute("aria-checked"), at: txt(SW().closest(".v2ac-sec").querySelector("h4")), over: over(), small: small() }; SW().click(); await sleep(300); r.calls = [...calls]; r.then = !!SW(); r.lost = document.activeElement === document.body; await scene((s) => { noFall(s); s.work.mine.ai.codex = use("none"); }); r.one = !!SW(); await scene(); r.never = !!SW(); return r; });
  const other = (w) => { w.team = [{ member: "sm", name: "상민", is_me: false, key: "claude", partial: false, spares: [SM], ...use("ok") }]; w.runner = { member: "sm", name: "상민", source: "db", is_me: false }; };
  const DUTY = "자료 정리 담당", duty = async (edit) => { await scene(edit, "workspace"); return rowsOf(DUTY); };
  await step("replace", async () => { const r = await duty(W(other)); byText("내가 맡기").click(); await sleep(50); const b = box(), before = calls.length; await press("내가 맡기"); return { r, b, before, calls: [...calls] }; });
  await step("bare", async () => { await duty(W((w) => { other(w); w.mine.ai = { claude: use("none"), codex: use("none") }; w.mine.using = null; })); byText("내가 맡기").click(); await sleep(50); const none = box().t; await duty(W((w) => { other(w); w.mine.ai.claude = use("none"); w.mine.using = "codex"; })); byText("내가 맡기").click(); await sleep(50); return { none, gpt: box().t }; });
  await step("trouble", async () => { const dead = (w, u) => { other(w); Object.assign(w.team[0], u || use("expired")); }, r = {};
    r.covered = await duty(W((w) => dead(w)));
    r.keyOnly = await duty((s) => { dead(s.work); s.ai.workspace = s.ai.workspace.slice(1); });
    r.allOut = await duty((s) => { dead(s.work); s.ai.workspace[0].state = "limit"; }); r.over = over();
    r.limit = await duty((s) => { dead(s.work, use("limit", new Date(2099, 11, 24, 9).toISOString())); s.ai.workspace = []; });
    r.none = await duty((s) => { dead(s.work, { ...use("none"), key: null }); s.ai.workspace = []; });
    r.plan = await duty((s) => { dead(s.work, use("plan")); s.ai.workspace = []; });
    r.others = await duty((s) => { dead(s.work); s.work.team[0].spares = []; });
    r.old = await duty((s) => { dead(s.work); delete s.work.team[0].spares; });
    r.blind = await duty((s) => { dead(s.work); s.aiDown = true; });
    r.fine = await duty((s) => { other(s.work); s.ai.workspace = []; }); return r; });
  await step("partial", async () => ({ rows: await duty(W((w) => { w.team.push({ member: "sm", name: "상민", is_me: false, key: "claude", partial: true, ...use("ok") }); })), subs: subs(DUTY) }));
  const nobody = (w) => { w.team = []; w.runner = { member: null, name: null, source: "default", is_me: false }; };
  await step("noLogin", async () => { const edit = (s) => { none(s); s.ai.workspace = s.ai.workspace.slice(1); s.work.mine.ai = { claude: use("none"), codex: use("none") }; s.work.mine.using = null; s.work.mine.spares = []; nobody(s.work); }; const before = await duty(edit); byText("내가 맡기").click(); await sleep(100); return { before, sel: txt(pane().querySelector(".v2ac-tabs [aria-selected=true]")), calls: [...calls], ask: $$(".v2ac-sub").length, say: /먼저 Claude나 ChatGPT에 로그인해 주세요/.test(txt(document.getElementById("toasts"))), focus: document.activeElement.dataset.f }; });
  await step("noLogin2", async () => { const bare = (s) => { s.work.mine.ai = { claude: use("none"), codex: use("none") }; s.work.mine.using = null; nobody(s.work); }, go = async (edit) => { await duty((s) => { bare(s); edit(s); }); byText("내가 맡기").click(); await sleep(100); return { sel: txt(pane().querySelector(".v2ac-tabs [aria-selected=true]")), own: ownRow(), focus: document.activeElement.dataset.f, calls: [...calls], ask: $$(".v2ac-sub").length, say: txt(document.getElementById("toasts")) }; };
    const others = await go((s) => { s.work.mine.spares = []; }), sep = await go((s) => { s.work.mine.spares = []; off("none", false)(s); }), old = await go((s) => { delete s.work.mine.spares; }); await go((s) => { s.work.mine.spares = [SM]; }); return { others, sep, old, spare: $$(".v2ac-sub").length }; });
  await step("workDown", async () => { await scene((s) => { s.workDown = true; }); const mine = rowsOf("내 계정").length, a = txt(pane()); $$(".v2ac-tabs button")[1].click(); await sleep(50); return { mine, a, ws: rowsOf("워크스페이스 계정").length, b: txt(pane()) }; });
  await step("app", async () => { const kept = await duty(W((w) => { other(w); w.can_change_runner = false; })); await duty(W((w) => { nobody(w); w.can_change_runner = false; })); byText("내가 맡기").click(); await sleep(50); await press("내가 맡기"); return { kept, calls: [...calls] }; });
  await step("member", async () => { await scene((s) => { const w = s.work; other(w); w.team = [{ name: "상민", is_me: false, key: "claude", partial: false }]; w.is_admin = false; w.can_change_runner = false; s.ai.is_admin = false; s.ai.workspace = [{ kind: "login", provider: "anthropic", owner_name: "상민", name: null }]; }, "workspace"); const t = sec(DUTY), bg = (e) => getComputedStyle(e.querySelector(".v2ac-bx")).backgroundColor, off = bg(t), r = { tab: txt($$(".v2ac-tabs button")[1]), dim: txt(pane().querySelector(".v2ac-tabs .off")), rows: rows(), btns: $$("button, a", t).length, over: over() }; $$(".v2ac-tabs button")[0].click(); await sleep(50); return { ...r, bg: off !== bg(sec("내 계정")) }; });
  await step("keys", async () => { await scene(); menuOf("a:" + C).click(); const openN = $$(".v2ac-mp").length; document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return { openN, after: $$(".v2ac-mp").length, modal: !!pane(), focus: document.activeElement.dataset.f }; });
  await step("down", async () => { await scene((s) => { s.down = true; }); const a = txt(pane()), mine = rowsOf("내 계정").length; $$(".v2ac-tabs button")[1].click(); return { a, mine, work: rows().length }; });
  await step("time", async () => { const now = new Date(2026, 11, 24, 7), L = AI.view.limitText; return [L(null, now), L("bad", now), L(new Date(2026, 11, 24, 0).toISOString(), now), L(new Date(2026, 11, 25, 12, 30).toISOString(), now)]; });
  await step("since", async () => { const now = new Date(2026, 11, 25, 7), C = AI.view.connectedText; return [C(new Date(2026, 11, 24, 15).toISOString(), now), C(new Date(2025, 11, 31, 12).toISOString(), now), C(null, now), C(undefined, now), C("bad", now)]; });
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
    empty: 'scene(s=>{s.ai.mine=[];s.accounts[0].loggedIn=false})', adding: 'scene().then(async()=>{byText("계정 추가").click();await sleep(50);await press("Claude")})', choose: 'scene().then(()=>byText("계정 추가").click())', wsPick: 'scene(null,"workspace").then(()=>byText("내 계정 승격").click())', wsPromote: 'scene(null,"workspace").then(async()=>{byText("내 계정 승격").click();await sleep(50);await press("내 Claude")})', wsKey: 'scene(s=>{s.ai.workspace=s.ai.workspace.slice(0,1)},"workspace").then(()=>byText("API 키 추가").click())', token: 'scene(s=>{s.mode="token"}).then(async()=>{byText("계정 추가").click();await sleep(50);await press("ChatGPT")})',
    bad: 'scene(s=>{s.ai.mine[0].state="login";Object.assign(s.ai.mine[1],{shared:true,shared_changed:true})})',
    first: 'scene(s=>{s.ai.mine=[];s.accounts[0].loggedIn=false;s.ai.first=true;s.ai.workspace=[];s.central={n:0,done(){s.ai.mine=[acc("anthropic","me")]}}}).then(async()=>{byText("로그인",sec("내 계정")).click();await sleep(5000)})',
    ws: 'scene(null,"workspace")', wsNone: 'scene(s=>{s.ai.workspace=[]},"workspace")',
    member: `scene(s=>{const w=s.work;${sm}w.is_admin=false;w.can_change_runner=false;w.mine.ai={claude:use("ok",null,true),codex:use("none")};s.ai.is_admin=false;s.ai.workspace=s.ai.workspace.map(({kind,provider,owner_name,name})=>({kind,provider,owner_name,name}))},"workspace")`,
    stored: 'scene(s=>{s.ai.mine[0].via="stored";s.ai.mine[1].via="stored"}).then(()=>pickMenu("a:login:anthropic:me"))', central: 'scene(s=>{s.ai.mine[0].via="stored"}).then(()=>pickMenu("a:login:anthropic:me","중앙 컴퓨터의 로그인으로 바꾸기"))', fall: 'scene(s=>{s.work.mine.fallback=false})',
    own: 'scene(s=>{s.work.session_login_allowed=false;s.work.separate_login={state:"none",needed:true};s.work.mine.spares=[]})',
    duty: `scene(s=>{const w=s.work;${sm}Object.assign(w.team[0],use("expired"));s.ai.workspace=s.ai.workspace.slice(1);w.team.push({member:"lee",name:"이서연",is_me:false,key:"codex",partial:true,...use("ok")})},"workspace")`, take: `scene(s=>{const w=s.work;${sm}},"workspace").then(()=>byText("내가 맡기").click())`,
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
  for (const [k, v] of Object.entries(r)) if (v?.err) console.log(`장면 ${k} 이 중간에 멈췄다 (${size}) — ${v.err}`);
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
    assert.match(r.lentpc.guide, /다시 로그인할 필요가 없습니다/);
    eq(r.lentpc.rows, [row("Claude", null, "관리"), row("ChatGPT", null, "로그인")]); eq(r.lentpc.sub, "중앙 컴퓨터의 내 로그인을 사용합니다"); eq(r.lentpc.m, ["다른 계정으로 로그인"]);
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
  T("A14b ★ 구독을 쓸 수 없음 — 다시 로그인하라고 하지 않고 까닭을 그대로 보여 준다. 워크스페이스 계정에서는 다음 순위가 «사용 중» 이다", () => {
    const o = r.ended; eq(o.mine, row("Claude", "구독을 쓸 수 없음", "관리")); eq(o.bl, 0); assert.ok(o.m.includes("계정 바꾸기") && o.m.includes("로그아웃"), JSON.stringify(o.m));
    eq(o.ws, [row("상민님의 Claude", "구독을 쓸 수 없음", "관리"), row("API 키", "사용 중", "관리"), row("원준님의 ChatGPT", null, "관리")]); assert.ok(o.over <= 0);
  });
  T("A15 승격 · 할당한 뒤 계정이 바뀌었으면 다시 누르게 한다", () => { eq(r.moved.r[0], row("Claude", "계정이 바뀜 · 다시 승격 필요", "다시 승격", "관리")); eq(r.moved.r[1], row("ChatGPT", "계정이 바뀜 · 지피에 다시 할당 필요", "다시 할당", "관리")); eq(r.moved.b.options, ["지피"]); });
  T("A16 워크스페이스 계정(관리자) — 누구의 어느 AI · 키의 하루 한도 · 차례", () => {
    eq(r.ws.all, ["워크스페이스 계정", "자료 정리 담당"]); eq(r.ws.rows.slice(0, 2), [row("상민님의 Claude", "사용 중", "관리"), row("API 키", null, "관리")]); eq(r.ws.subs, ["1순위", "2순위 · 앱마다 하루 500만 토큰까지"]); eq(r.ws.m, [["순서 내리기", "목록에서 빼기"], ["순서 올리기", "키 바꾸기", "키 지우기"]]); eq(r.ws.foot, ["내 계정 승격"]);
    eq(r.wsOrder.calls, [`${AC}/order {"list":"workspace","ids":["key:anthropic:workspace","login:anthropic:sm"]}`]); eq(r.wsOrder.rows.slice(0, 2), [["API 키", "사용 중"], ["상민님의 Claude", null]]);
    assert.match(r.wsDrop.b.t, /상민님의 Claude를 워크스페이스 계정에서 뺄까요\?.*다른 사람의 일이 멈춥니다/); eq(r.wsDrop.calls, [`${AC}/unshare {"id":"login:anthropic:sm"}`]); eq(r.wsDrop.rows[0], "API 키");
  });
  T("A17 [내 계정 승격] — 여럿이면 고르고, 여기서도 약관을 말한다", () => { eq(r.wsAdd.b.bs, ["취소", "내 Claude", "내 ChatGPT"]); assert.match(r.wsAdd.c.t, /ChatGPT 약관/); eq(r.wsAdd.calls, [`${AC}/share {"id":"${G}"}`]); eq(r.wsAdd.rows.slice(0, 3), ["상민님의 Claude", "API 키", "원준님의 ChatGPT"]); });
  T("A17b ★ 맨 아래 단추로 연 칸 — 고르는 중에는 위아래가 같은 만큼 비고, 고른 뒤에는 그 계정의 줄이 칸 위에 선다. 바로 윗줄(API 키)에 붙은 물음처럼 보이지 않는다", () => {
    const pick = { who: null, top: 16, bottom: 16, out: 0 }, under = (...who) => ({ who, top: 0, bottom: 16, out: 0 });
    eq(r.wsAdd.at, [pick, under("ChatGPT", "codex@example.test")]); eq(r.add.at, [pick, under("Claude", null)]); eq(r.key.at, under("API 키", null)); eq(r.promote.at, under("ChatGPT", "2순위 · codex@example.test"), "제 줄이 있으면 그 줄 아래 그대로");
  });
  T("A18 API 키 — 하나도 없으면 말하고, 넣은 값만 보낸다. 바꿀 때는 적혀 있던 이름과 덧붙은 값을 지키고, 값은 화면에 보이지 않는다", () => {
    eq(r.key.empty, [row("워크스페이스 계정 없음", null)]); eq(r.key.foot, ["내 계정 승격", "API 키 추가"]); eq(r.key.kind, "password"); eq(r.key.calls, ['/org/credential {"kind":"anthropic_api_key","scope_key":"","secret":"sk-ant-1"}']);
    eq(r.key.change, ['/org/credential {"kind":"anthropic_api_key","scope_key":"","secret":"sk-ant-2","label":"회사 키","meta":{"workspace_id":"wrkspc_1"}}']);
  });
  T("A22 관리 권한이 없는 로그인(데스크톱 앱) — 차례만 고친다. 키를 넣고 지우는 단추는 없다", () => eq(r.wsApp, { foot: ["내 계정 승격"], m: ["순서 올리기"] }));
  T("A19 ★ 구성원 — 워크스페이스 쪽은 이름만 흐리게, 누를 것이 없다", () => { eq(r.wsMember, { rows: [row("상민님의 Claude", null), row("API 키", null)], btns: 0, off: true, h: "워크스페이스 계정관리자만", all: ["워크스페이스 계정관리자만", "자료 정리 담당관리자만"], dim: true }); });
  T("A20 한쪽을 못 읽어도 나머지는 보인다", () => { assert.match(r.aiDown.a, /불러오지 못했습니다/); eq(r.aiDown.dev, 2); assert.match(r.aiDown.b, /불러오지 못했습니다/); eq(r.aiDown.rest, 1); });
  T("A23 AI 가 쓰는 칸이라 서버가 거절하면 권한 탓을 하지 않고 어디서 여는지 말한다", () => { for (const t of [r.aiHuman.a, r.aiHuman.b]) { assert.match(t, /라이블리 앱/); assert.doesNotMatch(t, /권한|memory/); } eq(r.aiHuman.dev, 2); });
  T("A24 까닭이 없는 403 은 전처럼 권한이 없다고 말한다", () => { for (const t of [r.aiScope.a, r.aiScope.b]) assert.match(t, /권한\(memory\)이 없습니다/); });
  T("A21 구성원마다 홈이 없는 서버 — 거기 로그인은 모두의 것이라 내 계정으로 따로 로그인하고, 중앙 컴퓨터는 아래에 보인다", () => { eq(r.oneHome.pcs, ["아이맥", "사무실 맥미니", "중앙 컴퓨터"]); assert.match(r.oneHome.c[0], /^\/ai\/accounts\/login\/start /); eq(r.oneHome.dev.map((x) => x.n), ["Claude", "ChatGPT"]); });
  T("P5 ★ «자동 실행 업무» 칸은 없다 — 따로 연결해 둔 것이 있고 자료 정리를 맡은 사람에게도. 담당은 계정이 아니라 사람이다", () => {
    eq(r.admin.old, false); eq(r.admin.rows, [{ h: "자료 정리 담당", rows: [row("원준님", null)] }]); eq(r.admin.sw, 0); eq(r.admin.dim, 0);
    eq(r.admin.adv, ["Claude", "ChatGPT", "중앙 컴퓨터의 로그인을 자료 정리에 사용"], "맨 아래 — 로그인 정보 직접 넣기 둘과 관리자의 스위치");
  });
  T("P6 ★ 따로 연결해 둔 로그인 — ChatGPT 는 그 로그인의 이메일, Claude 는 연결한 날. 중앙 로그인의 이메일을 말하지 않는다", () => {
    eq(r.stored.subs, ["1순위 · 1월 2일 연결", "2순위 · kept-codex@example.test", "3순위 · Claude"]); eq(r.stored.noMail, ["1순위 · 1월 2일 연결", "2순위 · 1월 3일 연결", "3순위 · Claude"], "이메일을 모르면 연결한 날");
    eq(r.stored.down, ["1순위", "2순위 · kept-codex@example.test", "3순위 · Claude"], "연결한 날을 읽지 못했으면 적지 않는다");
  });
  T("P7 ★ 그 줄의 [계정 바꾸기] · [다시 로그인]은 그 로그인만 새로 한다 — 중앙 컴퓨터의 로그인을 시작하지 않는다", () => {
    eq(r.stored.change, ['/me/headless-login/start {"harness":"claude","restart":true}']); eq(r.stored.again, ['/me/headless-login/start {"harness":"codex","restart":true}']);
  });
  T("P8 ★ 중앙에도 로그인이 있으면 그것으로 바꾼다 — 따로 연결한 것만 지우고, 풀리는 것이 있을 때만 다시 하라고 말한다. 중앙에 없거나 확인하지 못했으면 그 메뉴가 없다", () => {
    const o = r.toCentral, M = "중앙 컴퓨터의 로그인으로 바꾸기"; assert.ok(r.stored.m[0].includes(M)); assert.ok(!r.stored.m[1].includes(M)); assert.ok(!o.unsure.includes(M)); assert.ok(!r.mine.m.flat().includes(M), "중앙의 로그인을 쓰는 줄에는 없다");
    assert.match(o.b.t, /중앙 컴퓨터의 Claude 로그인으로 바꿀까요\?따로 연결해 둔 로그인은 지웁니다\. 승격하거나 할당해 둔 것은 다시 해야 합니다\./); eq(o.before, 0); eq(o.one, ['/me/credential/delete {"kind":"claude_oauth","scope_key":""}']); eq(o.open, false);
    assert.doesNotMatch(o.plain, /승격하거나/); assert.ok(!o.down.includes(M), "중앙 로그인이 자료 정리에 쓰이는지 읽지 못했으면 권하지 않는다");
  });
  T("P21 ★ 중앙 로그인을 자료 정리에 쓰지 않는 곳에서만 — 따로 로그인할 자리가 «내 계정» 에 한 줄로 보이고, 그 로그인만 새로 한다", () => {
    const s = r.separate, none = row("자료 정리용 로그인", "로그인 안 됨", "로그인"); eq(s.allowed, null, "보통은 없다"); eq(s.none, none); eq(s.rows, ["Claude", "ChatGPT", "예비 Max", "자료 정리용 로그인", null], "계정들 아래 · [계정 추가] 위");
    eq(s.expired, row("자료 정리용 로그인", "로그인 만료", "로그인")); eq(s.plan, row("자료 정리용 로그인", "구독을 쓸 수 없음", "로그인")); eq(s.notMine, null, "내 이름으로 도는 일이 없으면 묻지 않는다"); eq(s.covered, null, "이어서 쓸 워크스페이스 계정이 있으면 멈추지 않는다"); eq(s.coveredOut, none, "그것도 한도면 말한다"); eq([s.down, s.old], [null, null], "읽지 못했거나 옛 서버");
    eq(s.choose.bs, ["취소", "Claude", "ChatGPT"]); eq(s.before, []); eq(s.calls, ['/me/headless-login/start {"harness":"codex","restart":true}'], "중앙 컴퓨터의 로그인을 시작하지 않는다"); eq(s.focus, "own"); assert.ok(s.over <= 0 && s.blue <= 1); eq(s.small, []);
    assert.ok(!r.offMenu.includes("중앙 컴퓨터의 로그인으로 바꾸기"), "그리로 바꾸면 자료 정리가 멈춘다"); assert.ok(r.offMenu.includes("로그아웃"));
  });
  T("P9 한도 초과 시 다른 AI — 꺼 둔 사람에게만, «내 계정» 아래에 보인다. 켜면 없어진다", () => {
    eq([r.fall.label, r.fall.on, r.fall.at], ["자료 정리 중 한도 초과 시 ChatGPT 사용", "false", "내 계정"]); eq(r.fall.calls, ['/me/headless/prefs {"fallback":true}']); eq(r.fall.then, false); eq(r.fall.lost, false, "초점을 잃지 않는다"); eq(r.fall.one, false, "AI 가 하나뿐이면 쓸 다른 것이 없다"); eq(r.fall.never, false);
  });
  T("P10 ★ 담당의 로그인 문제는 이어서 쓸 수 있는 워크스페이스 계정이 하나도 없을 때만 말한다 — API 키는 이 일에 쓰지 않는다", () => {
    const t = r.trouble, st = (x) => x.map((y) => [y.n, y.st]); eq(st(t.covered), [["상민님", null]]); eq(st(t.keyOnly), [["상민님", "로그인 만료"]]); eq(st(t.allOut), [["상민님", "로그인 만료"]]);
    eq(st(t.limit), [["상민님", "한도 초과 · 12월 24일 오전 9시에 풀림"]]); eq(st(t.none), [["상민님", "로그인 안 됨"]]); eq(st(t.plan), [["상민님", "구독을 쓸 수 없음"]]); eq(st(t.others), [["상민님", "로그인 만료"]], "★ 쓸 수 있는 로그인이 있어도 이 사람의 일로는 갈 수 없는 것이면 말한다"); eq(st(t.old), [["상민님", "로그인 만료"]], "옛 서버"); eq(st(t.blind), [["상민님", "로그인 만료"]], "워크스페이스 계정을 읽지 못했으면 아는 것을 말한다"); eq(st(t.fine), [["상민님", null]]);
  });
  T("P11 일부 작업만 다른 사람 — 그 줄에 적는다", () => { eq(r.partial.rows, [row("원준님", null), row("상민님", null)]); eq(r.partial.subs, ["일부 작업"]); });
  T("P12 쓸 로그인이 하나도 없으면 «내 계정» 으로 보낸다 — 서버를 부르지 않는다", () => { eq(r.noLogin.before, [row("정하지 않음", null, "내가 맡기")]); eq([r.noLogin.sel, r.noLogin.calls, r.noLogin.ask, r.noLogin.say], ["내 계정", [], 0, true]); eq(r.noLogin.focus, "tab:mine"); });
  T("P12b ★ 맡을 수 있나는 실제로 이어 쓸 수 있는 계정만 본다 — 없으면 로그인할 자리로 보낸다. 중앙 로그인을 쓰지 않는 곳이면 따로 로그인하는 줄을 보여 준다", () => {
    const { others, sep, old, spare } = r.noLogin2, FIRST = /먼저 Claude나 ChatGPT에 로그인해 주세요/; for (const x of [others, sep, old]) eq([x.sel, x.calls, x.ask], ["내 계정", [], 0]);
    eq([others.own, others.focus], [null, "tab:mine"]); assert.match(others.say, FIRST); assert.match(old.say, FIRST); eq([sep.own, sep.focus], [row("자료 정리용 로그인", "로그인 안 됨", "로그인"), "own"]); assert.match(sep.say, /먼저 자료 정리용 계정에 로그인해 주세요/); eq(spare, 1, "이어 쓸 계정이 있으면 물어보고 맡는다");
  });
  T("P13 ★ [내가 맡기] — 내 권한과 내 계정이 쓰인다는 것과 약관을 말한 뒤에 부른다. 쓰일 내 계정이 없으면 그 말은 없다", () => {
    eq(r.replace.r, [row("상민님", null, "내가 맡기")]); eq(r.replace.b.t.replace(/취소.*$/, ""), "자료 정리에 내 계정을 쓸까요?내 권한으로 자료를 읽고, 내 계정도 이 일에 씁니다. " + TERMS + " ChatGPT 약관은 계정을 다른 사람과 함께 쓰는 것을 허용하지 않습니다.");
    eq(r.replace.before, 0); eq(r.replace.calls, ["/me/headless/runner/replace {}"]); eq(r.bare.none.replace(/취소.*$/, ""), "자료 정리에 내 계정을 쓸까요?내 권한으로 자료를 읽습니다."); assert.match(r.bare.gpt, /ChatGPT 약관/); assert.doesNotMatch(r.bare.gpt, /Claude 약관/);
  });
  T("P14 관리 권한 없는 로그인 — 정해진 자리는 못 바꾸고 빈 자리만 채운다", () => { eq(r.app.kept, [row("상민님", null)]); eq(r.app.calls, ["/me/headless/runner {}"]); });
  T("P15 구성원 — 이름만 흐리게, 누를 것이 없다", () => { eq(r.member.tab, "워크스페이스 계정"); eq(r.member.dim, "워크스페이스 계정"); eq(r.member.btns, 0); eq(r.member.bg, true); eq(r.member.rows, [{ h: "자료 정리 담당관리자만", rows: [row("상민님", null)] }]); });
  T("P16 Escape 는 메뉴만 닫는다", () => eq(r.keys, { openN: 1, after: 0, modal: true, focus: "menu:a:login:anthropic:me" }));
  T("P17 한쪽을 못 읽어도 다른 쪽은 보인다", () => { assert.match(r.down.a, /컴퓨터를 불러오지 못했습니다/); eq(r.down.mine, 4); eq(r.down.work, 1);
    eq(r.workDown.mine, 4); assert.doesNotMatch(r.workDown.a, /불러오지 못했습니다/, "담당을 못 읽은 것은 계정 목록과 상관없다"); eq(r.workDown.ws, 3); assert.match(r.workDown.b, /자료 정리 담당을 불러오지 못했습니다/); });
  T("P18 풀리는 때 글", () => eq(r.time, ["한도 초과", "한도 초과", "한도 초과 · 오늘 오전 12시에 풀림", "한도 초과 · 12월 25일 오후 12시 30분에 풀림"]));
  T("P20 연결한 날 — 해가 다르면 해까지, 모르면 비운다", () => eq(r.since, ["12월 24일 연결", "2025년 12월 31일 연결", "", "", ""]));
  T("P19 옆으로 넘치지 않고 13px 보다 작은 글이 없다", () => { for (const k of ["mine", "empty", "ws", "admin", "trouble", "fall", "member"]) assert.ok(r[k].over <= 0, `${k} 넘침 ${r[k].over}`); eq([...r.mine.small, ...r.ws.small, ...r.admin.small, ...r.fall.small], []); for (const k of ["mine", "ws", "admin"]) assert.ok(r[k].blue <= 1, k); });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
