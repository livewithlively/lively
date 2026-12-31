// #6745 — 에이전트 화면의 «실행 계정» · «부탁한 사람» · 실행 한 줄의 계정을 실제 크롬에서 돌린다(진짜 「에이전트」 앱 · 가짜 서버).
//  무엇을 지키나: 할당 전에 약관을 말하고, 누르기 전에는 부르지 않으며, 해제와 API 키 스위치는 할 수 있는 사람에게만 있고, 남이 부탁한 예약을 고치면 그 사람의 계정을 쓰지 않게 풀린다.
// 실행: npm run build && node scripts/agents-account-runtime.test.mjs      (SHOT=<폴더> 를 주면 페이지를 남긴다)
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { LIVELY_NAMES } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(import.meta.dirname, ".."), chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "39-ds3.css", "40-v2.css", "../../apps/builtin/agent-record/ui/agents.css", "90-dark.css", "91-controls.css"].map((f) => path.join(ROOT, "public/styles", f));
const bundle = buildSync({ stdin: { contents: "import { renderAgentsApp } from './apps/builtin/agent-record/ui/app.ts'; import { mount } from './apps/builtin/agent-record/ui/main.ts'; import { state } from './web/core.ts'; export { mount, renderAgentsApp, state };", resolveDir: ROOT, loader: "ts" }, bundle: true, loader: { ".css": "empty" }, alias: LIVELY_NAMES, format: "iife", globalName: "AG", write: false, platform: "browser", target: "es2020", logLevel: "silent" }).outputFiles[0].text;

function PAGE_SETUP() {
  window.J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  window.calls = [];
  window.it = (id, owner, name, o) => ({ account: { kind: "login", provider: "anthropic", id }, id: "login:anthropic:" + id, owner, owner_name: name, name: null, schedulesOnly: false, mine: owner === "me", state: { code: "ready", until: null }, ...o });
  window.base = () => ({
    account: { agent: "liv", availability: { available: true, code: "ready" }, connected: true, manages: true, is_admin: true, provider: "anthropic", keys: true, daily_tokens: 5000000, assigned: [it("sm", "sm", "상민")],
      workspace: [it("sm", "sm", "상민"), it("tm", null, null, { name: "운영팀 Max", state: { code: "limit", until: null } }), { ...it("workspace", null, null), account: { kind: "key", provider: "anthropic", id: "workspace" } }] },
    mine: [{ id: "login:anthropic:me", provider: "anthropic", name: null, state: "ready" }, { id: "login:openai:me", provider: "openai", name: null, state: "ready" }],
    routines: [{ key: "r1", title: "아침 확인", cron: "0 9 * * 1-5", task_md: "어제 전환을 잰다", enabled: true, asked_by: "sm" }, { key: "r2", title: "주간 정리", cron: "0 9 * * 1-5", task_md: "정리한다", enabled: true }],
  });
  window.srv = window.base();
  window.fetch = async (url, init) => {
    const p = new URL(String(url), location.href).pathname.replace("/api/ui", ""), post = init && init.method === "POST", b = post ? JSON.parse(init.body || "{}") : null, s = window.srv;
    if (post && p !== "/record/agents/liv/exposure") window.calls.push(p + " " + JSON.stringify(b));
    if (p === "/record/agents/liv/account/keys") { s.account.keys = b.on; return J(s.account); }
    if (p === "/record/agents/liv/account") return s.down ? J({ error: "막힘" }, 503) : J(s.account);
    if (p === "/ai/accounts") return J({ mine: s.mine, workspace: [], agents: [] });
    if (p === "/ai/accounts/assign") { s.account.assigned.push(it(b.id.split(":")[2], "me", "원준")); return J({}); }
    if (p === "/ai/accounts/unassign") { s.account.assigned = s.account.assigned.filter((x) => x.id !== b.id); return J({}); }
    if (p === "/dash/members") return J({ members: [{ id: "me", display_name: "원준" }, { id: "sm", display_name: "상민" }] });
    if (p === "/record/agents/define") return J({ status: "applied" });
    if (p === "/record/agents/liv/duties") return J({ agent: "liv", revision: "one", editable: true, apply_allowed: true, duties: s.routines });
    if (p === "/record/agents/liv/duty") return J({ revision: "two", decision: "apply" });
    if (p === "/record/agents/liv") {
      return J({ agent: { key: "liv", name: "리브", default: true, stage: "working", sponsor: "sm", charter_md: "비서" }, goals: [], decisions: [], beliefs: [], principles: [], questions: [], waiting: [], due: [], boundaries: [], rights: [], feedback: [], viewer_may_request: true,
        runs: [{ id: 1, label: "주간 정리", status: "done", at: "2026-12-22T09:00:00Z", account: { kind: "login", provider: "openai", owner_name: "원준", name: null, why: "workspace", passed: [{ kind: "login", provider: "anthropic", owner_name: "상민", name: null, code: "limit" }] } }, { id: 2, label: "1:1 대화", status: "done", at: "2026-12-22T08:00:00Z" }],
        spec: { instructions_md: "", tools: null, routines: s.routines, requesters: [{ kind: "all" }], writes: [] } });
    }
    return J({});
  };
  window.sleep = (ms) => new Promise((z) => setTimeout(z, ms)); window.txt = (e) => (e ? e.textContent.replace(/\s+/g, " ").trim() : null);
  window.$$ = (s, r) => [...(r || document).querySelectorAll(s)]; window.byText = (t, r) => $$("button", r).find((b) => txt(b) === t);
  window.tile = (h) => $$(".ag-tile").find((x) => txt(x.querySelector("h3")) === h);
  window.steps = () => $$(".ag-ord", tile("실행 계정")).map((x) => ({ t: txt(x.querySelector("strong")), s: $$("small", x).map((y) => txt(y)), b: $$("button", x).map(txt), sw: x.querySelector(".ag-sw") ? x.querySelector(".ag-sw").checked : null }));
  window.scene = async (edit, tab = "settings") => {
    window.srv = window.base(); if (edit) edit(window.srv); calls.length = 0;
    const app = document.getElementById("app"); app.replaceChildren();
    await AG.renderAgentsApp(app, ["agents", "liv"], new URLSearchParams("tab=" + tab));
    for (let i = 0; i < 200 && tab === "settings" && !(tile("실행 계정") && !/읽는 중/.test(txt(tile("실행 계정")))); i++) await sleep(20);
    await sleep(80);
  };
}
async function PAGE_MAIN() {
  const R = {}, step = async (k, f) => { try { R[k] = await f(); } catch (e) { R[k] = { err: String((e && e.stack) || e).slice(0, 500) }; } };
  const over = () => { const c = tile("실행 계정"); return c ? c.scrollWidth - c.clientWidth : 0; }, dialog = () => document.querySelector(".ov-box");
  await step("full", async () => { await scene(); return { s: steps(), over: over(), t: txt(tile("실행 계정")) }; });
  await step("assign", async () => { byText("내 계정 할당").click(); await sleep(120); const box = document.querySelector(".ag-acct-o"), t = txt(box), sel = !!box.querySelector("select"), before = calls.length, focus = txt(document.activeElement); byText("할당", box).click(); await sleep(200); return { t, sel, before, focus, calls: [...calls], s: steps()[1] }; });
  await step("again", async () => { calls.length = 0; byText("내 계정 할당").click(); await sleep(120); return { box: !!document.querySelector(".ag-acct-o"), said: txt(document.getElementById("toasts")), calls: [...calls] }; });
  await step("cancel", async () => { await scene(); byText("내 계정 할당").click(); await sleep(120); byText("취소", document.querySelector(".ag-acct-o")).click(); await sleep(50); return { box: !!document.querySelector(".ag-acct-o"), calls: [...calls], focus: txt(document.activeElement) }; });
  await step("two", async () => { await scene((s) => { s.mine.push({ id: "login:anthropic:own-claude-00000000000000a1", provider: "anthropic", name: "예비 Max", state: "limit" }); }); byText("내 계정 할당").click(); await sleep(120); const sel = document.querySelector(".ag-acct-o select"), opts = [...sel.options].map((o) => o.textContent); sel.value = sel.options[1].value; byText("할당", document.querySelector(".ag-acct-o")).click(); await sleep(200); return { opts, calls: [...calls] }; });
  await step("drop", async () => { await scene(); byText("해제").click(); await sleep(120); const t = txt(dialog()), before = calls.length; byText("해제", dialog()).click(); await sleep(250); return { t, before, calls: [...calls], s: steps()[1] }; });
  await step("keys", async () => { await scene(); tile("실행 계정").querySelector(".ag-ord .ag-sw").click(); await sleep(200); return { calls: [...calls], sw: steps()[3].sw }; });
  await step("member", async () => { await scene((s) => { s.account = { agent: "liv", availability: { available: false, code: "limit_reached", message: "한도가 찼어요" }, connected: true, manages: false, is_admin: false, provider: "anthropic", assigned: [it("me", "me", "원준")] }; }); return { s: steps(), t: txt(tile("실행 계정")) }; });
  await step("sponsor", async () => { await scene((s) => { s.account.is_admin = false; s.account.keys = false; }); return steps()[3]; });
  await step("down", async () => { await scene((s) => { s.down = true; }); return { t: txt(tile("실행 계정")), rest: !!tile("역할") && !!tile("업무 기억") }; });
  await step("runs", async () => { await scene(null, "work"); return $$(".ag-li", tile("실행")).map((x) => txt(x.querySelector("small"))); });
  await step("heading", async () => {
    const head = document.querySelector(".ag-top.one");
    const title = head.querySelector("h1");
    const sponsor = head.querySelector(".ag-sponsor").getBoundingClientRect();
    const names = document.createRange();
    names.selectNodeContents(title);
    const boxes = Array.from(names.getClientRects()).filter(rect => rect.width);
    return { buttons: $$(".ag-btn", head).map(txt), fits: boxes.length > 0 &&
      boxes.every(box => box.right <= sponsor.left || box.bottom <= sponsor.top || box.top >= sponsor.bottom) &&
      title.scrollWidth <= title.clientWidth };
  });
  const box = () => tile("업무 편집");
  const field = name => box().querySelector('[aria-label="' + name + '"]');
  const type = (el, v) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
  const edit = async (key = "r1") => {
    await scene(null, "work");
    const row = () => $$(".ag-li", tile("업무")).find(x => txt(x.querySelector("strong")) === { r1: "아침 확인", r2: "주간 정리" }[key]);
    for (let i = 0; i < 100 && !row(); i++) await sleep(20);
    byText("수정", row()).click();
    for (let i = 0; i < 100 && field("업무 선택")?.value !== key; i++) await sleep(20);
    await sleep(80);
  };
  const asker = () => {
    const f = field("부탁한 사람");
    return [f.value, txt(f.selectedOptions[0]), txt(box().querySelector(".ag-asker-note"))];
  };
  const saved = async () => {
    calls.length = 0;
    type(field("업무 변경 이유"), "담당 일정을 정리합니다.");
    byText("저장", box()).click(); await sleep(200);
    const c = calls.find(x => x.startsWith("/record/agents/liv/duty "));
    const req = c && JSON.parse(c.slice(c.indexOf(" ")));
    return req && { duty: req.duty, patch: req.patch };
  };
  await step("asker", async () => {
    await edit();
    const first = asker(), task = field("업무 내용");
    type(task, "다른 일");
    const lost = asker(), locked = field("부탁한 사람").querySelector('[value="current"]').disabled;
    type(task, "어제 전환을 잰다");
    const back = [asker(), byText("미리보기", box()).disabled];
    type(task, "다른 일");
    return { first, lost, locked, back, saved: await saved() };
  });
  await step("askMe", async () => {
    await edit("r2");
    type(field("부탁한 사람"), "me");
    const on = asker(), s = await saved();
    await edit("r2");
    type(field("부탁한 사람"), "me"); type(field("부탁한 사람"), "none");
    const quiet = byText("미리보기", box()).disabled;
    type(field("업무 내용"), "고친다");
    return { on, s, quiet, noAsker: await saved() };
  });
  await step("unask", async () => { await edit(); type(field("부탁한 사람"), "none"); return saved(); });
  await step("noSchedule", async () => {
    await edit();
    type(field("업무 일정"), "");
    const hidden = !!field("부탁한 사람").closest("[hidden]");
    return { hidden, s: await saved() };
  });
  await step("mount", async () => {
    window.srv = window.base(); const app = document.getElementById("app"); app.replaceChildren();
    let route = "#/agents/liv?tab=settings"; const hear = new Set(), seen = () => [!!tile("실행 계정"), !!tile("실행")];
    const leave = AG.mount(app, { app: "agent-record", shell: { route: () => route, desk: { onData: (f) => { hear.add(f); return () => hear.delete(f); } } } });
    const tell = async (asked) => { for (const f of [...hear]) f(asked); await sleep(250); };
    await sleep(400); const first = seen(); route = "#/agents/liv?tab=work"; await tell(false); const fresh = seen(); await tell(true); const moved = seen();
    leave(); route = "#/agents/liv?tab=settings"; await tell(true); return { first, fresh, moved, left: seen(), hear: hear.size };
  });
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}
const links = CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("");
//  가짜 서버를 먼저 세운다 — 셸 코드는 실리자마자 사람 명부를 읽는다.
const html = (main) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">${links}<body><pre id=out hidden></pre><div id=toasts></div><main id=app></main><script>window.addEventListener("error",(e)=>{const o=document.getElementById("out");if(!o.textContent)o.textContent=JSON.stringify({pageError:e.message+" "+((e.error&&e.error.stack)||"").slice(0,300)})+"ENDRESULT"})</script><script>(${PAGE_SETUP})()</script><script>${bundle.replace(/<\/script/g, "<\\/script")}</script><script>AG.state.me = { userId: "me", name: "원준", role: "admin", scopes: ["admin"], agent_record: true };${main}</script>`;
if (process.env.SHOT) {
  mkdirSync(process.env.SHOT, { recursive: true });
  for (const f of CSS) writeFileSync(path.join(process.env.SHOT, path.basename(f)), readFileSync(f));
  const only = (h, also = "") => `.then(async()=>{${also}document.documentElement.dataset.theme="light";$$(".ag-tile,.ag-top,.ag-tabs,.ag-now,.ag-save").forEach((x)=>{if(x!==tile("${h}"))x.style.display="none"})})`;
  const S = { agent: "scene()" + only("실행 계정"), assign: "scene()" + only("실행 계정", 'byText("내 계정 할당").click();await sleep(150);'), duties: 'scene(null,"work")' + only("업무"), runs: 'scene(null,"work")' + only("실행") };
  for (const [k, js] of Object.entries(S)) writeFileSync(path.join(process.env.SHOT, k + ".html"), html(js));
}
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 30).join("\n     ")}`); } };
const eq = assert.deepEqual, SIZES = ["390,844", "1440,900"];
for (const size of SIZES) {
  const got = readOut(await dumpDom(chrome, { html: html(`(${PAGE_MAIN})()`), serve: true, copy: CSS, prefix: "agents-account-", virtualTimeBudget: 60000, timeoutMs: 60000, args: [`--window-size=${size}`] }));
  if (!got.text) { console.log(`FAIL 결과 없음 (${size}) — ${got.out}`); process.exit(1); }
  const r = JSON.parse(got.text), T = (n, f) => t(`${n} (${size})`, f);
  if (r.pageError) { console.log("FAIL 페이지 오류 — " + r.pageError); process.exit(1); }
  T("B1 차례 넷 — 이름 · 막힌 까닭 · 할 수 있는 단추. 쓸 수 있으면 상태를 따로 말하지 않는다", () => {
    eq(r.full.s, [{ t: "요청한 사람의 계정", s: ["사람이 시킨 일에만"], b: [], sw: null }, { t: "할당된 계정", s: ["상민 님의 Claude해제"], b: ["해제", "내 계정 할당"], sw: null }, { t: "워크스페이스 계정", s: ["상민 님의 Claude", "운영팀 Max · 한도 초과"], b: [], sw: null }, { t: "API 키", s: ["에이전트를 모두 합쳐 하루 500만 토큰까지"], b: [], sw: true }]);
    assert.ok(r.full.over <= 0, `넘침 ${r.full.over}`); assert.ok(!/쓸 수 있어요/.test(r.full.t));
  });
  T("B2 ★ 할당 — 약관을 말하고, 누르기 전에는 부르지 않는다. 고를 것이 하나면 고르는 칸이 없다", () => { assert.match(r.assign.t, /내 Claude를 리브에 할당할까요\?누가 시킨 일이든 이 에이전트가 내 한도를 쓰며, Claude 약관은/); eq([r.assign.sel, r.assign.before, r.assign.focus], [false, 0, "할당"]); eq(r.assign.calls, ['/ai/accounts/assign {"id":"login:anthropic:me","agent":"liv"}']); eq(r.assign.s.s, ["상민 님의 Claude해제", "내 Claude해제"]); });
  T("B3 이미 다 할당했으면 말하고 부르지 않는다 · 취소하면 아무 일도 없다", () => { eq([r.again.box, r.again.calls], [false, []]); assert.match(r.again.said, /이미 할당했어요/); eq(r.cancel, { box: false, calls: [], focus: "내 계정 할당" }); });
  T("B4 내 계정이 여럿이면 고른다 — 다른 회사의 계정은 없다", () => { eq(r.two.opts, ["내 Claude", "내 예비 Max"]); eq(r.two.calls, ['/ai/accounts/assign {"id":"login:anthropic:own-claude-00000000000000a1","agent":"liv"}']); });
  T("B5 해제 — 한 번 묻고, 하던 일이 멈춘다고 말한다", () => { assert.match(r.drop.t, /상민 님의 Claude 할당을 해제할까요\?.*리브의 일이 멈춰요/); eq(r.drop.before, 0); eq(r.drop.calls, ['/ai/accounts/unassign {"id":"login:anthropic:sm","agent":"liv"}']); eq(r.drop.s.s, ["없음"]); });
  T("B6 API 키 — 관리자만 켜고 끈다. 책임자에게는 말로", () => { eq(r.keys, { calls: ['/record/agents/liv/account/keys {"on":false}'], sw: false }); eq([r.sponsor.sw, r.sponsor.s.at(-1)], [null, "꺼짐"]); });
  T("B7 책임자가 아닌 사람 — 내가 할당한 것만 보고 거둔다. 쓸 수 없으면 까닭을 말한다", () => { eq(r.member.s.map((x) => [x.t, x.s[0], x.b]), [["요청한 사람의 계정", "사람이 시킨 일에만", []], ["할당된 계정", "내 Claude해제", ["해제", "내 계정 할당"]], ["워크스페이스 계정", "모든 에이전트가 함께 써요", []]]); assert.match(r.member.t, /지금은 쓸 수 없어요한도가 찼어요/); });
  T("B8 이 칸을 못 읽어도 나머지 설정은 보인다", () => { assert.match(r.down.t, /막힘|503/); eq(r.down.rest, true); });
  T("B9 실행 한 줄에 쓴 계정과 까닭 — 기록이 없으면 말하지 않는다", () => { assert.match(r.runs[0], /원준 님의 ChatGPT · 상민 님의 Claude 한도 초과/); assert.ok(!/님의/.test(r.runs[1]), r.runs[1]); });
  T("B9a 담당 이름과 상태가 책임자 얼굴에 겹치지 않는다", () => {
    eq(r.heading, { buttons: ["지금 실행", "새 대화"], fits: true });
  });
  T("B10 부탁한 사람 — 남이 부탁한 일을 고치면 풀린다고 말하고, 되돌리면 그대로다", () => {
    eq(r.asker.first.slice(0, 2), ["current", "상민 님이 부탁한 일"]);
    assert.match(r.asker.first[2], /상민 님의 AI 계정/);
    eq(r.asker.lost[0], "none"); eq(r.asker.locked, true); assert.match(r.asker.lost[2], /상민 님의 계정을 쓰지 않습니다/);
    eq(r.asker.back, [r.asker.first, true]);
    eq(r.asker.saved, { duty: "r1", patch: { task_md: "다른 일" } }, "자동 해제될 때 남의 계정을 다시 지정하지 않는다");
    eq(r.noSchedule, { hidden: true, s: { duty: "r1", patch: { cron: "" } } });
  });
  T("B11 ★ 내가 부탁한 일 — 켜면 본인만 지정하고, 끄고 되돌리면 바뀌지 않는다. 남의 계정도 해제할 수 있다", () => {
    eq(r.askMe.on.slice(0, 2), ["me", "내가 부탁한 일"]); assert.match(r.askMe.on[2], /내 AI 계정/);
    eq(r.askMe.s, { duty: "r2", patch: { asked_by: "me" } });
    eq(r.askMe.quiet, true); eq(r.askMe.noAsker, { duty: "r2", patch: { task_md: "고친다" } });
    eq(r.unask, { duty: "r1", patch: { asked_by: null } });
  });
  T("B12 ★ 셸이 다시 연 것(asked)이면 지금 주소로 그린다 — 새 판만 온 것이면 그대로 두고, 떠난 뒤에는 듣지 않는다", () => { eq(r.mount, { first: [true, false], fresh: [true, false], moved: [false, true], left: [false, true], hear: 0 }); });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
