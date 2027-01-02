// 워크스페이스 목록의 [더 보기] — 작은 메뉴(넓은 화면) · 아래 판(폰)과 나가기 · 삭제 확인창 (#7109)
//
// 사양(행마다 단언 하나 이상):
//  R1  줄에는 이름 · 배지 · [더 보기] 단추 하나만 있다. 초대 아이콘과 ✕ 는 없다
//  R2  혼자 쓰는 곳 → 사람 초대 / 워크스페이스 삭제 · 팀 → 사람 초대 / 워크스페이스 나가기 · 나가는 일은 맨 끝, 빨간색
//  R3  primary → 사람 초대만
//  R4  초대 축이 없는 서버(member_count 없음) → primary 가 아닌 줄에는 [더 보기] 가 없다
//  R5  메뉴가 열려도 워크스페이스 목록의 높이는 그대로다(줄 안에 펼쳐지지 않는다)
//  R6  Esc 는 메뉴만 닫는다 · 다시 누르면 목록이 닫힌다
//  P1  폰 → 화면 아래 판 · 머리글에 워크스페이스 이름 / 넓은 화면 → 머리글 없음
//  C1  삭제 → 이름이 든 확인창 · 취소하면 요청 0건 · 확인하면 삭제 요청 1건
//  C2  팀에서 나가기 → 나가기 요청 1건 · transfer_to 없음
//  C3  관리자가 나뿐 → 넘겨받을 사람을 고르기 전에는 확인을 못 누른다 · 나는 후보에 없다 · 고르면 transfer_to 가 실린다
//  C4  확인창 제목 왼쪽에 세로줄이 없다
//  W1  페이지 오류 0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const chrome = findChrome();
if (!chrome) { console.log("skip  워크스페이스 더 보기 메뉴 시험에 크롬이 필요합니다."); process.exit(0); }
const root = path.resolve(import.meta.dirname, "..");
const bundle = buildSync({
  stdin: { contents: "export { openWorkspacePopover, mountRail } from './web/v2/rail.ts'; export { state } from './web/core.ts';", resolveDir: root, loader: "ts" },
  define: { "import.meta.url": JSON.stringify("file:///runtime.js") },
  bundle: true, format: "iife", globalName: "APP", write: false, logLevel: "error", platform: "browser",
}).outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const css = ["01-base.css", "03-components.css", "05-admin.css", "40-v2.css", "42-v2-panes.css", "47-v2-rail.css", "49-v2-ctx.css", "50-mobile.css"]
  .map((f) => readFileSync(path.join(root, "public/styles", f), "utf8")).join("\n").replace(/<\/style/gi, "<\\/style");
const shell = `<!doctype html><html lang="ko" data-theme="light"><meta charset="utf-8"><style>${css}
html,body{margin:0;height:100%}*{transition:none!important;animation:none!important}</style>
<div id="v2-root"><nav id="rail" class="v2-rail"></nav><button id="anchor">열기</button></div><pre id="out" hidden></pre><script>${bundle}</script>`;

//  아래 판은 맨 바깥 창에서만 뜬다(ctx-menu.ts asSheet) — 액자가 아니라 경우마다 페이지를 따로 연다.
async function run(key, old) {
  const out = { errors: [] }, sent = [], W = window, D = document;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SPACES = [
    { slug: "primary", name: "우리 회사", kind: "team", is_primary: true, role: "owner", member_count: 5, owner_count: 2 },
    { slug: "solo", name: "혼자 쓰는 곳", kind: "personal", role: "owner", member_count: 1, owner_count: 1 },
    { slug: "team", name: "함께 쓰는 곳", kind: "team", role: "member", member_count: 4, owner_count: 1 },
    { slug: "mine", name: "내가 관리하는 곳", kind: "team", role: "owner", member_count: 3, owner_count: 1 },
  ];
  W.addEventListener("error", (e) => out.errors.push(String(e.message)));
  W.addEventListener("unhandledrejection", (e) => out.errors.push(String(e.reason?.stack || e.reason)));
  W.fetch = async (url, init) => {
    const p = new URL(String(url), "http://x").pathname; let body = {};
    if (init?.method === "POST" && p.includes("/me/workspaces/")) sent.push([p.split("/").pop(), JSON.parse(init.body)]);
    if (p.endsWith("/me/workspaces")) body = { workspaces: old ? SPACES.map(({ member_count, ...w }) => w) : SPACES };
    if (p.endsWith("/people")) body = { members: [
      { member_id: "me", role: "owner", display_name: "나", is_me: true }, { member_id: "kim", role: "member", display_name: "김하늘", is_me: false }] };
    return new W.Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  };
  const $ = (s) => D.querySelector(s), $$ = (s) => [...D.querySelectorAll(s)];
  const wait = async (fn, what) => { for (let i = 0; i < 100; i++) { if (fn()) return; await sleep(15); } throw Error(`${key}: ${what}`); };
  const esc = () => { (D.activeElement || D.body).dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); };
  const list = () => $(".v2-wspop[role=menu]:not(.pop-out)");   // 폰의 판은 내려가는 동안 잠깐 남는다
  const open = async () => { if (!list()) W.APP.openWorkspacePopover($("#anchor")); await wait(() => list()?.textContent.includes("혼자 쓰는 곳"), "목록 미표시"); };
  const more = (name) => $(`.v2-wspop-more[aria-label="${name} 더 보기"]`);
  const menu = async (name) => { await open(); more(name).click(); await wait(() => $(".pn-ctx:not(.pop-out)"), name + " 메뉴 미표시"); await sleep(30); };
  const items = () => $$(".pn-ctx:not(.pop-out) button.pn-ctx-i").map((n) => n.querySelector(".pn-ctx-l")?.textContent ?? n.textContent);
  const ask = async (name) => { await wait(() => !$(".ov-confirm"), "앞 확인창이 남음"); await menu(name); $(".pn-ctx:not(.pop-out) .danger").click(); await wait(() => $(".ov-confirm"), name + " 확인창 미표시"); };
  const btn = (t) => $$(".ov-confirm-acts button").find((b) => b.textContent === t);
  try {
    W.APP.state.me = { userId: "me", display_name: "나", org_name: "우리 회사", workspace: { kind: "team" }, workspace_registry: { active: true } };
    W.APP.mountRail($("#rail")); await sleep(80); await open();
    out.more = $$(".v2-wspop-more").map((b) => b.getAttribute("aria-label"));
    out.legacy = $$(".v2-wspop-x, .v2-wspop-add, .v2-wspop-exit").length;
    if (old) throw null;
    const h = list().getBoundingClientRect().height;
    await menu("혼자 쓰는 곳"); out.solo = items();
    const box = $(".pn-ctx:not(.pop-out)").getBoundingClientRect();
    out.atBottom = Math.abs(box.bottom - innerHeight) <= 1; out.inside = box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight + 1;
    out.head = $(".pn-ctx:not(.pop-out)").textContent.includes("혼자 쓰는 곳"); out.sameHeight = list().getBoundingClientRect().height === h;
    out.last = $$(".pn-ctx:not(.pop-out) button.pn-ctx-i").pop().classList.contains("danger"); out.expanded = more("혼자 쓰는 곳").getAttribute("aria-expanded");
    esc(); await sleep(40); out.escMenuOnly = !$(".pn-ctx:not(.pop-out)") && !!list() && more("혼자 쓰는 곳").getAttribute("aria-expanded") === "false";
    esc(); await sleep(40); out.escList = !list();
    await menu("우리 회사"); out.primary = items(); esc(); await sleep(30);
    await menu("함께 쓰는 곳"); out.team = items(); esc(); await sleep(30);

    await ask("혼자 쓰는 곳"); out.askName = $(".ov-confirm-msg").textContent; out.bar = W.getComputedStyle($(".ov-confirm h3")).borderLeftWidth;
    btn("취소").click(); await sleep(250); out.cancelSent = sent.length;
    await ask("혼자 쓰는 곳"); btn("삭제").click(); await wait(() => sent.length === 1, "삭제 요청 없음"); await sleep(250);
    await ask("함께 쓰는 곳"); btn("나가기").click(); await wait(() => sent.length === 2, "나가기 요청 없음"); await sleep(250);
    await ask("내가 관리하는 곳"); const sel = $(".ov-confirm select"); await wait(() => sel.options.length === 2, "후보 미표시");
    out.heirs = [...sel.options].map((o) => o.value); out.held = btn("넘기고 나가기").disabled;
    btn("넘기고 나가기").click(); await sleep(30); out.heldSent = sent.length;
    sel.value = "kim"; sel.dispatchEvent(new W.Event("change")); out.free = !btn("넘기고 나가기").disabled;
    btn("넘기고 나가기").click(); await wait(() => sent.length === 3, "넘기기 요청 없음"); out.sent = sent;
  } catch (e) { if (e) out.error = String(e.stack || e); }
  document.getElementById("out").textContent = JSON.stringify(out) + "ENDRESULT";
}
const R = { cases: {} };
await Promise.all([["wide", 1200], ["phone", 520], ["old", 1200, true]].map(async ([key, width, old]) => {
  const html = `${shell}<script>(${run})(${JSON.stringify(key)}, ${!!old});</script>`;
  const got = readOut(await dumpDom(chrome, { html, prefix: "ws-row-menu-", virtualTimeBudget: 20000, args: [`--window-size=${width},900`] }));
  assert.ok(got.text, key + ": " + (got.out || "결과 없음"));
  R.cases[key] = JSON.parse(got.text);
}));
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));
for (const [k, c] of Object.entries(R.cases)) { assert.equal(c.error, undefined, k); assert.deepEqual(c.errors, [], "W1 " + k); }
for (const key of ["wide", "phone"]) {
  const c = R.cases[key], at = (r) => `${r} ${key}`;
  assert.equal(c.more.length, 4, at("R1")); assert.equal(c.legacy, 0, at("R1"));
  assert.deepEqual(c.solo, ["사람 초대", "워크스페이스 삭제"], at("R2")); assert.deepEqual(c.team, ["사람 초대", "워크스페이스 나가기"], at("R2"));
  assert.ok(c.last, at("R2")); assert.deepEqual(c.primary, ["사람 초대"], at("R3"));
  assert.ok(c.sameHeight, at("R5")); assert.equal(c.expanded, "true", at("R5")); assert.ok(c.escMenuOnly, at("R6")); assert.ok(c.escList, at("R6"));
  assert.ok(c.inside, at("P1")); assert.equal(c.atBottom, key === "phone", at("P1")); assert.equal(c.head, key === "phone", at("P1"));
  assert.match(c.askName, /혼자 쓰는 곳/, at("C1")); assert.equal(c.cancelSent, 0, at("C1"));
  assert.deepEqual(c.sent, [["delete", { slug: "solo" }], ["leave", { slug: "team" }], ["leave", { slug: "mine", transfer_to: "kim" }]], at("C1 C2 C3"));
  assert.deepEqual(c.heirs, ["", "kim"], at("C3")); assert.ok(c.held && c.free, at("C3")); assert.equal(c.heldSent, 2, at("C3"));
  assert.equal(c.bar, "0px", at("C4"));
}
assert.deepEqual(R.cases.old.more, ["우리 회사 더 보기"], "R4");
console.log("워크스페이스 더 보기 메뉴 통과 — 넓은 화면 · 폰 · 초대 축 없는 서버");
