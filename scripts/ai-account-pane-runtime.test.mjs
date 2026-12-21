// #6657 — [환경설정 ▸ AI 계정] 을 실제 크롬에서 돌린다(진짜 설정 창 · 가짜 서버).
//  무엇을 지키나: 두 곳(AI 세션 · 팀 워크스페이스 관리 · 자동 실행 업무)이 갈려 보이고, 구성원에게 팀 쪽은 이름만 보이며(누를 것 없음),
//  상태마다 단추가 맞고, 누르면 맞는 서버 길을 부른다.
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
  window.calls = [];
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
  });
  window.srv = window.base();
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href), p = u.pathname, post = init && init.method === "POST";
    if (post) window.calls.push(p.replace("/api/ui", "") + " " + String(init.body || ""));
    if (p === "/api/ui/me/ai-accounts") return window.srv.down ? J({ error: "x" }, 503) : J({ accounts: window.srv.accounts, devices: window.srv.devices });
    if (p === "/api/ui/me/ai-accounts/identity") return J({ identity: u.searchParams.get("ai") + "@example.test" });
    if (p === "/api/ui/me/headless") return J(window.srv.work);
    if (p === "/api/ui/me/ai-login/start") return J({ id: "job1", state: "running", url: "https://claude.example.test/login" });
    if (p === "/api/ui/ai-account") return J({ seats: [], settings: {} });
    if (p === "/api/ui/me/headless/prefs") { const b = JSON.parse(init.body); Object.assign(window.srv.work.mine, b); if (b.default) window.srv.work.mine.using = b.default; return J({ ok: true }); }
    return J({ ok: true });
  };
  AI.state.me = { userId: "me", name: "원준", role: "admin" };
  window.sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  window.pane = () => document.querySelector(".v2ac");
  window.txt = (e) => (e ? e.textContent.replace(/\s+/g, " ").trim() : null);
  window.$$ = (s, r) => [...(r || pane()).querySelectorAll(s)];
  window.byText = (t, r) => $$("button, a", r).find((b) => txt(b) === t);
  window.rows = () => $$(".v2ac-sec").map((s) => ({ h: txt(s.querySelector("h4")), rows: $$("li", s).map((l) => ({ n: txt(l.querySelector("b")), st: txt(l.querySelector(".v2ac-st")), bs: $$(".v2ac-ac > button, .v2ac-ac > .v2ac-mn > button", l).map(txt) })) }));
  window.scene = async (edit, aiTab) => {
    document.querySelectorAll("dialog, .overlay, .modal-back").forEach((d) => d.remove());
    const x = document.querySelector(".v2me-x, [aria-label='닫기']"); if (x) x.click();
    window.srv = window.base(); if (edit) edit(window.srv); window.calls.length = 0;
    AI.openMeModal({ tab: "aiacct", ...(aiTab ? { aiTab } : {}) });
    await sleep(300);
  };
}
async function PAGE_MAIN() {
  const R = {};
  const step = async (k, f) => { try { R[k] = await f(); } catch (e) { R[k] = { err: String((e && e.stack) || e).slice(0, 400) }; } };
  const W = (f) => (s) => f(s.work);
  const over = () => { const c = document.querySelector(".v2me-cont") || pane(); return c.scrollWidth - c.clientWidth; };
  const small = () => $$("*").filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && e.getClientRects().length && parseFloat(getComputedStyle(e).fontSize) < 13).map(txt);
  const blue = () => $$(".btn-primary").length;
  await step("sess", async () => { await scene(); return { t: txt(pane()), tabs: $$(".v2ac-tabs button").map(txt), sel: txt(pane().querySelector(".v2ac-tabs [aria-selected=true]")), pcs: $$(".v2ac-pcs button").map(txt), rows: rows(), over: over(), small: small() }; });
  await step("off", async () => { byText("사무실 맥미니").click(); await sleep(50); return rows(); });
  await step("logout", async () => { byText("중앙 컴퓨터").click(); await sleep(50); byText("관리").click(); const m = $$(".v2ac-mp button").map(txt); byText("로그아웃").click(); const ask = txt(pane().querySelector(".v2ac-sub")); const before = calls.length; byText("로그아웃", pane().querySelector(".v2ac-sub")).click(); await sleep(200); return { m, ask, before, calls: [...calls] }; });
  await step("login", async () => { byText("로그인").click(); await sleep(400); return { sub: txt(pane().querySelector(".v2ac-sub")), calls: calls.filter((c) => /login\/start/.test(c)) }; });
  await step("admin", async () => { await scene(null, "work"); return { rows: rows(), over: over(), small: small(), sw: txt(pane().querySelector(".v2ac-swr")), blue: blue(), dim: $$(".v2ac-sec.off, .v2ac-tabs .off").length }; });
  await step("def", async () => { $$('[data-f="menu:w:codex"]')[0].click(); const m = $$(".v2ac-mp button").map(txt); byText("기본으로 쓰기").click(); await sleep(250); return { m, calls: [...calls], rows: rows()[1].rows, sw: txt(pane().querySelector(".v2ac-swr")) }; });
  await step("fall", async () => { calls.length = 0; pane().querySelector('[data-f="fall"]').click(); await sleep(250); return { calls: [...calls], on: pane().querySelector('[data-f="fall"]').getAttribute("aria-checked"), focus: document.activeElement.dataset.f }; });
  await step("cut", async () => { await scene(W((w) => { w.mine.ai.codex = use("none"); }), "work"); pane().querySelector('[data-f="menu:w:claude"]').click(); byText("연결 끊기").click(); const ask = txt(pane().querySelector(".v2ac-sub")); byText("연결 끊기", pane().querySelector(".v2ac-sub")).click(); await sleep(200); return { ask, calls: [...calls], sw: $$('[data-f="fall"]').length }; });
  await step("limit", async () => { await scene(W((w) => { w.mine.ai.claude = use("limit", new Date(2026, 11, 24, 9).toISOString()); w.mine.using = "codex"; w.team[0] = { ...w.team[0], ...use("limit") }; }), "work"); return { rows: rows(), over: over(), blue: blue() }; });
  await step("expired", async () => { await scene(W((w) => { w.mine.ai.claude = use("expired"); w.mine.using = "codex"; }), "work"); return { rows: rows()[1].rows, blue: blue() }; });
  await step("none", async () => { await scene(W((w) => { w.mine.ai = { claude: use("none"), codex: use("none") }; w.mine.using = null; w.team = []; w.runner = { member: null, name: null, source: "default", is_me: false }; }), "work"); const r = rows(), b = blue(); byText("정하기").click(); await sleep(50); return { r, b, calls: [...calls], ask: $$(".v2ac-sub").length }; });
  await step("via", async () => { await scene(W((w) => { w.mine.ai = { claude: use("ok", null, true), codex: use("none") }; }), "work"); return rows()[1].rows; });
  const other = (w) => { w.team = [{ member: "sm", name: "상민", is_me: false, key: "claude", partial: false, ...use("ok") }]; w.runner = { member: "sm", name: "상민", source: "db", is_me: false }; };
  await step("replace", async () => { await scene(W(other), "work"); const r = rows()[0].rows; byText("바꾸기").click(); const ask = txt(pane().querySelector(".v2ac-sub")); byText("바꾸기", pane().querySelector(".v2ac-sub")).click(); await sleep(200); return { r, ask, calls: [...calls] }; });
  await step("app", async () => { await scene(W((w) => { other(w); w.can_change_runner = false; }), "work"); const kept = rows()[0].rows; await scene(W((w) => { w.team = []; w.runner = { member: null, name: null, source: "default", is_me: false }; w.can_change_runner = false; }), "work"); byText("정하기").click(); byText("정하기", pane().querySelector(".v2ac-sub")).click(); await sleep(200); return { kept, calls: [...calls] }; });
  await step("member", async () => { await scene(W((w) => { other(w); w.team = [{ name: "상민", is_me: false, key: "claude", partial: false }]; w.is_admin = false; w.can_change_runner = false; }), "work"); const t = pane().querySelector(".v2ac-sec.off"); return { tab: txt($$(".v2ac-tabs button")[1]), dim: txt(pane().querySelector(".v2ac-tabs .off")), rows: rows(), btns: $$("button, a", t).length, over: over(), bg: getComputedStyle(t.querySelector(".v2ac-bx")).backgroundColor !== getComputedStyle($$(".v2ac-sec:not(.off) .v2ac-bx")[0]).backgroundColor }; });
  await step("keys", async () => { const b = $$('[data-f="menu:w:claude"]')[0]; b.click(); const openN = $$(".v2ac-mp").length; document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return { openN, after: $$(".v2ac-mp").length, modal: !!pane(), focus: document.activeElement.dataset.f }; });
  await step("down", async () => { await scene((s) => { s.down = true; }); const a = txt(pane()); $$(".v2ac-tabs button")[1].click(); return { a, work: rows().length }; });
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
    sess: "scene()", admin: 'scene(null,"work")',
    limit: 'scene(s=>{const w=s.work;w.mine.ai.claude=use("limit",new Date(2026,11,24,9).toISOString());w.mine.using="codex"},"work")',
    member: `scene(s=>{const w=s.work;${sm}w.is_admin=false;w.can_change_runner=false},"work")`,
    ask: `scene(s=>{const w=s.work;${sm}},"work").then(()=>byText("바꾸기").click())`,
    first: 'scene(s=>{const w=s.work;w.mine.ai={claude:use("none"),codex:use("none")};w.mine.using=null},"work").then(()=>byText("연결").click())',
    adv: 'scene().then(()=>AI.openMeModal({tab:"advanced"}))',
  };
  for (const [k, js] of Object.entries(S)) writeFileSync(path.join(process.env.SHOT, k + ".html"), html(js));
}
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 30).join("\n     ")}`); } };
const eq = assert.deepEqual;
for (const size of ["390,844", "768,1000", "1440,900"]) {
  const got = readOut(await dumpDom(chrome, { html: html(`(${PAGE_MAIN})()`), serve: true, copy: CSS, prefix: "ai-account-", virtualTimeBudget: 60000, timeoutMs: 60000, args: [`--window-size=${size}`] }));
  if (!got.text) { console.log(`FAIL 결과 없음 (${size}) — ${got.out}`); process.exit(1); }
  const r = JSON.parse(got.text);
  if (r.pageError) { console.log("FAIL 페이지 오류 — " + r.pageError); process.exit(1); }
  const T = (n, f) => t(`${n} (${size})`, f);
  const row = (n, st, ...bs) => ({ n, st, bs });
  T("P1 탭 이름과 처음 펼친 쪽 · 컴퓨터 탭 · AI 는 둘뿐", () => {
    eq(r.sess.tabs, ["AI 세션", "팀 워크스페이스 관리 · 자동 실행 업무"]); eq(r.sess.sel, "AI 세션");
    eq(r.sess.pcs, ["아이맥", "사무실 맥미니", "중앙 컴퓨터"]); eq(r.sess.rows[0].rows.map((x) => x.n), ["Claude", "ChatGPT"]);
  });
  T("P2 꺼진 컴퓨터는 상태만", () => eq(r.off[0].rows, [row("Claude", "꺼져 있음"), row("ChatGPT", "꺼져 있음")]));
  T("P3 중앙 로그아웃 — 한 번 묻고 부른다", () => { eq(r.logout.m, ["계정 바꾸기", "로그아웃"]); eq(r.logout.before, 0); eq(r.logout.calls, ['/me/ai-accounts/logout {"harness":"claude"}']); });
  T("P4 중앙 로그인 — 세션 용도로 연다", () => { eq(r.login.calls.length, 1); assert.match(r.login.calls[0], /"harness":"codex"/); assert.ok(!/headless/.test(r.login.calls[0])); });
  T("P5 관리자 — 두 묶음 이름이 탭 이름과 같다", () => {
    eq(r.admin.rows, [{ h: "팀 워크스페이스 관리", rows: [row("원준님의 Claude", "사용 중")] }, { h: "자동 실행 업무", rows: [row("Claude", "사용 중", "관리"), row("ChatGPT", null, "관리")] }]);
    eq(r.admin.sw, "한도 초과 시 ChatGPT 사용"); eq(r.admin.dim, 0);
  });
  T("P6 기본으로 쓰기 — 기본이 앞줄로 오고 스위치가 다른 AI 를 말한다", () => { eq(r.def.m, ["기본으로 쓰기", "계정 바꾸기", "연결 끊기"]); eq(r.def.calls, ['/me/headless/prefs {"default":"codex"}']); eq(r.def.rows.map((x) => x.n), ["ChatGPT", "Claude"]); eq(r.def.sw, "한도 초과 시 Claude 사용"); });
  T("P7 스위치", () => { eq(r.fall.calls, ['/me/headless/prefs {"fallback":false}']); eq(r.fall.on, "false"); eq(r.fall.focus, "fall"); });
  T("P8 연결 끊기 — 팀 작업도 멈추면 말하고, 하나뿐이면 스위치가 없다", () => { assert.match(r.cut.ask, /팀 워크스페이스 관리도 멈춥니다/); eq(r.cut.calls, ['/me/credential/delete {"kind":"claude_oauth","scope_key":""}']); eq(r.cut.sw, 0); });
  T("P9 한도 초과 — 풀리는 때와 [계정 바꾸기]", () => { eq(r.limit.rows[1].rows, [row("Claude", "한도 초과 · 12월 24일 오전 9시에 풀림", "계정 바꾸기", "관리"), row("ChatGPT", "사용 중", "관리")]); eq(r.limit.rows[0].rows[0].st, "한도 초과"); });
  T("P10 로그인 만료 — [다시 연결]", () => { eq(r.expired.rows[0], row("Claude", "로그인 만료", "다시 연결", "관리")); eq(r.expired.blue, 1); });
  T("P11 아무것도 없음 — [연결] · 파란 단추 하나 · 팀은 연결부터", () => { eq(r.none.r[1].rows, [row("Claude", null, "연결"), row("ChatGPT", null, "연결")]); eq(r.none.b, 1); eq(r.none.r[0].rows, [row("정하지 않음", null, "정하기")]); eq(r.none.calls, []); eq(r.none.ask, 0); });
  T("P12 중앙 로그인을 빌려 쓰는 중", () => eq(r.via[0], row("Claude", "중앙 컴퓨터 로그인으로 사용 중", "연결")));
  T("P13 팀 계정 바꾸기 — 약관을 말하고 replace 를 부른다", () => { eq(r.replace.r, [row("상민님의 Claude", "사용 중", "바꾸기")]); assert.match(r.replace.ask, /Claude 약관/); eq(r.replace.calls, ["/me/headless/runner/replace {}"]); });
  T("P14 관리 권한 없는 로그인 — 정해진 자리는 못 바꾸고 빈 자리만 채운다", () => { eq(r.app.kept, [row("상민님의 Claude", "사용 중")]); eq(r.app.calls, ["/me/headless/runner {}"]); });
  T("P15 구성원 — 이름은 둘 다, 팀 쪽은 흐리고 누를 것이 없다", () => {
    eq(r.member.tab, "팀 워크스페이스 관리 · 자동 실행 업무"); eq(r.member.dim, "팀 워크스페이스 관리"); eq(r.member.btns, 0); eq(r.member.bg, true);
    eq(r.member.rows[0], { h: "팀 워크스페이스 관리관리자만", rows: [row("상민님의 Claude", null)] }); eq(r.member.rows[1].rows[0], row("Claude", "사용 중", "관리"));
  });
  T("P16 Escape 는 메뉴만 닫는다", () => eq(r.keys, { openN: 1, after: 0, modal: true, focus: "menu:w:claude" }));
  T("P17 한쪽을 못 읽어도 다른 쪽은 보인다", () => { assert.match(r.down.a, /불러오지 못했습니다/); eq(r.down.work, 2); });
  T("P18 풀리는 때 글", () => eq(r.time, ["한도 초과", "한도 초과", "한도 초과 · 오늘 오전 12시에 풀림", "한도 초과 · 12월 25일 오후 12시 30분에 풀림"]));
  T("P19 옆으로 넘치지 않고 13px 보다 작은 글이 없다", () => { for (const k of ["sess", "admin", "limit", "member"]) assert.ok(r[k].over <= 0, `${k} 넘침 ${r[k].over}`); eq([...r.sess.small, ...r.admin.small], []); });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
