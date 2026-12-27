// #6707 — 새 세션 입력창과 격리 실행(상민 2026-12-23 «앱이나 웹으로 연 세션은 샌드박스가 기본, 고를 수도 있게»). 실제 화면 코드를 헤드리스 크롬에서 돌린다.
//  규칙의 표는 scripts/run-node-default.test.mjs G. 여기서는 사람이 누르는 길을 본다.
//   A 기본으로 격리 실행이 골라져 있고 그 자리에서 열린다 · 전에 골라 둔 컴퓨터도 같다
//   B ★ 격리 실행에 AI 로그인이 없으면 보내기 전에 묻는다 — [로그인] 은 중앙 로그인으로 가고 보내지 않는다 · [이 컴퓨터에서 직접 실행] 은 거기서 열고 기억해 다시 묻지 않는다
//   C 직접 실행할 수 없는 컴퓨터면 그 단추가 없다
//   E ★ 격리 실행을 지금 쓸 수 없으면 중앙에서 열고 왜 그런지 말한다
//   D ★ 글을 쓰기 시작하면 쉬는 격리 실행을 한 번 미리 켠다 · 켜져 있거나, 다른 칸에 쓰거나, 로그인이 없으면 켜지 않는다
import assert from "node:assert/strict";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(import.meta.dirname, ".."), chrome = findChrome();
if (!chrome) { console.log("skip  크롬이 없다"); process.exit(0); }
const bundle = buildSync({ stdin: { resolveDir: ROOT, contents: "export { createRunPicker } from './web/v2/run-picker.ts';" }, bundle: true, format: "iife", globalName: "APP", write: false,
  define: { "import.meta.url": JSON.stringify("file:///runtime.js") }, logLevel: "error" }).outputFiles[0].text;
const inner = `<!doctype html><meta charset="utf-8"><div id="toasts"></div><div class="v2-launch"><textarea id="ta"></textarea><div id="host"></div></div><textarea id="other"></textarea><script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>`;

async function page(inner) {
  const R = {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mac = { id: "mac", name: "맥북", mine: true, online: true, harnesses: ["claude", "shell"], logins: { claude: true }, sessions: 3 };
  const box = (o = {}, g = {}) => ({ id: "guest-1", name: "내 맥 (격리)", mine: true, online: true, harnesses: ["claude", "shell"], logins: { claude: true }, guest: { state: "ready", asleep: false, hostNode: "mac", used: true, ...g }, ...o });
  async function scene(nodes, prefs = {}, act, central = false) {
    const frame = document.createElement("iframe"); frame.srcdoc = inner; frame.style.cssText = "width:900px;height:600px"; document.body.append(frame);
    await new Promise((r) => frame.addEventListener("load", r, { once: true }));
    const W = frame.contentWindow, D = frame.contentDocument, posts = [], routes = [];
    const json = (o) => Promise.resolve(new W.Response(JSON.stringify(o), { headers: { "content-type": "application/json" } }));
    W.fetch = (url, o) => {
      if (o?.method && o.method !== "GET") posts.push(o.method + " " + url);
      if (String(url).includes("/terminal/config")) return json({ harnesses: [{ key: "claude", label: "Claude", flags: [] }], nodes, members: [] });
      return json({ accounts: [{ key: "claude", loggedIn: central }] });
    };
    //  액자(srcdoc)에는 출처가 없어 셸에 말하는 길(postMessage)이 막히고, 그때는 제 주소를 바꾼다(ctx-registry requestOpenRoute).
    W.addEventListener("hashchange", () => routes.push(W.location.hash));
    W.localStorage.clear(); W.localStorage.setItem("lively_term_create_prefs", JSON.stringify({ harness: "claude", ...prefs }));
    const picker = W.APP.createRunPicker(); D.getElementById("host").append(picker.el);
    for (let i = 0; i < 100 && !D.querySelector(".v2-run-node option:checked"); i++) await sleep(20);
    await sleep(60);
    const node = D.querySelector(".v2-run-node"), dialog = () => D.querySelector(".cl-box");
    const out = { shown: node.selectedOptions[0]?.textContent, value: node.value };
    const send = async (press) => {
      const p = picker.resolve(); for (let i = 0; i < 40 && !dialog(); i++) await sleep(10);
      const d = dialog(), said = d ? { title: d.querySelector("h3").textContent, alt: d.querySelector("[data-act=alt]")?.textContent ?? null } : null;
      if (d) d.querySelector(press === "cancel" ? ".btn-ghost" : `[data-act=${press}]`).click();
      const r = await p; await sleep(30); return { said, node: r && r.node, shown: node.selectedOptions[0]?.textContent, pref: JSON.parse(W.localStorage.getItem([...Array(W.localStorage.length).keys()].map((i) => W.localStorage.key(i)).find((k) => k.includes("::")) || "") || "{}").nodeDefault ?? null };
    };
    const type = async (id) => { const t = D.getElementById(id); t.value += "가"; t.dispatchEvent(new W.InputEvent("input", { bubbles: true })); await sleep(30); };
    Object.assign(out, await act({ send, type, posts, routes, picker, D, W, sleep })); picker.destroy(); frame.remove(); return out;
  }
  R.a = await scene([mac, box()], {}, async (x) => ({ sent: await x.send(), toast: x.D.getElementById("toasts").textContent }));
  R.asleep = await scene([mac, box({}, { state: "idle", asleep: true })], {}, async (x) => ({ sent: await x.send(), toast: x.D.getElementById("toasts").textContent }));
  R.quit = await scene([mac, box({ online: false }, { state: "off", reason: "quit" })], {}, async (x) => ({ sent: await x.send(), toast: x.D.getElementById("toasts").textContent }), true);
  R.old = await scene([mac, box()], { nodeDefault: "mac" }, async (x) => ({ sent: await x.send() }));
  const out = { logins: { claude: false } };
  R.login = await scene([mac, box(out)], {}, async (x) => ({ sent: await x.send("login"), routes: x.routes }));
  R.direct = await scene([mac, box(out)], {}, async (x) => ({ sent: await x.send("alt"), again: await x.send(), toast: x.D.getElementById("toasts").textContent }));
  R.cancel = await scene([mac, box(out)], {}, async (x) => ({ sent: await x.send("cancel"), routes: x.routes }));
  R.only = await scene([box(out, { hostNode: null })], {}, async (x) => ({ sent: await x.send("cancel") }));
  const wake = (nodes, id = "ta") => scene(nodes, {}, async (x) => { await x.type(id); await x.type(id); return { posts: x.posts }; });
  R.warm = await wake([mac, box({}, { state: "idle", asleep: true })]);
  R.awake = await wake([mac, box()]); R.elsewhere = await wake([mac, box({}, { state: "idle", asleep: true })], "other");
  R.noLogin = await wake([mac, box(out, { state: "idle", asleep: true })]);
  R.gone = await scene([mac, box({}, { state: "idle", asleep: true })], {}, async (x) => { x.picker.destroy(); await x.type("ta"); return { posts: x.posts }; });
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}
const html = `<!doctype html><meta charset="utf-8"><pre id="out">PENDING</pre><script>(${page.toString()})(${JSON.stringify(inner).replace(/<\/script/gi, "<\\/script")}).catch((e) => { document.getElementById("out").textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + "ENDRESULT"; });</script>`;
const res = readOut(await dumpDom(chrome, { html, serve: true, prefix: "run-picker-sandbox-", virtualTimeBudget: 40000, timeoutMs: 90000 }));
assert.ok(res.text, `결과가 없다 — ${res.out}`); const R = JSON.parse(res.text); assert.ok(!R.fatal, R.fatal);
let pass = 0; const t = (name, fn) => { fn(); pass++; console.log(`ok  ${name}`); };

t("A1 ★ 기본은 격리 실행 — 칸이 그렇게 말하고, 묻지 않고 거기서 연다", () => { assert.match(R.a.shown, /자동 · 🖥 맥북 \(분리된 공간에서 실행\)/); assert.deepEqual([R.a.sent.node, R.a.sent.said], ["guest-1", null]); });
t("A1b 쉬던 격리 실행이면 왜 기다리는지 말한다 · 켜져 있으면 말하지 않는다", () => { assert.equal(R.asleep.sent.node, "guest-1"); assert.match(R.asleep.toast, /실행할 준비를 하고 있습니다/); assert.equal(R.a.toast, ""); });
t("A2 ★ 전에 골라 둔 컴퓨터도 그 안의 격리 실행 — 칸과 열리는 곳이 같다", () => { assert.deepEqual([R.old.value, R.old.shown, R.old.sent.node], ["guest-1", "🖥 맥북 (분리된 공간에서 실행)", "guest-1"]); });
t("B1 ★ 로그인이 없으면 보내기 전에 묻는다 · [로그인] 은 중앙 로그인을 열고 보내지 않는다", () => {
  assert.match(R.login.sent.said.title, /로그인이 한 번 필요/); assert.equal(R.login.sent.said.alt, "이 컴퓨터에서 직접 실행"); assert.equal(R.login.sent.node, null); assert.equal(R.login.sent.pref, null, "고르지 않은 것을 기억한다");
  assert.equal(R.login.routes.length, 1); assert.match(R.login.routes[0], /login=claude/); assert.doesNotMatch(R.login.routes[0], /pc=/, "격리 실행 안에서만 쓰는 로그인으로 보낸다");
});
t("B2 ★ [직접 실행] 은 거기서 열고 기억한다 — 칸이 바뀌고 다음에는 묻지 않는다", () => {
  assert.deepEqual([R.direct.sent.node, R.direct.sent.pref, R.direct.sent.shown], ["mac", "direct:mac", "🖥 맥북 (직접 실행)"]); assert.deepEqual([R.direct.again.node, R.direct.again.said], ["mac", null]); assert.match(R.direct.toast, /실행 컴퓨터에서 바꿀 수 있습니다/);
});
t("B3 그만두면 보내지도 기억하지도 않는다", () => { assert.deepEqual([R.cancel.sent.node, R.cancel.sent.pref, R.cancel.routes.length], [null, null, 0]); });
t("E ★ 지금 쓸 수 없으면 중앙에서 열고 왜 그런지 말한다", () => { assert.deepEqual([R.quit.sent.node, R.quit.sent.said], ["", null]); assert.match(R.quit.toast, /맥북 \(분리된 공간에서 실행\)을 지금 쓸 수 없어 중앙 컴퓨터에서 엽니다/); });
t("C 직접 실행할 수 없는 컴퓨터면 그 단추가 없다", () => assert.equal(R.only.sent.said.alt, null));
t("D ★ 쓰기 시작하면 쉬는 격리 실행을 한 번만 미리 켠다 · 켜져 있거나 다른 칸이거나 로그인이 없거나 버린 칸이면 아니다", () => {
  assert.deepEqual(R.warm.posts, ["POST /api/ui/nodes/guest-1/guest/wake"]); for (const k of ["awake", "elsewhere", "noLogin", "gone"]) assert.deepEqual(R[k].posts, [], k);
});
console.log(`\n${pass} passed`);
