// #6478 — 요청 중 탭을 옮기면 보낸 홈이 사라지지 않고 나중에 그대로 열린다.
import assert from "node:assert/strict";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬이 없어 홈 전송 검증을 건너뜁니다"); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: "export { renderHome } from './web/v2/views.ts'; export { createTabs } from './web/v2/tabs.ts';", resolveDir: path.resolve(import.meta.dirname, "..") },
  bundle: true, format: "iife", globalName: "Home", write: false, platform: "browser", target: "es2020",
  define: { "import.meta.url": "location.href" },
}).outputFiles[0].text;

async function exercise() {
  const posts = [];
  let reply, loggedIn = false;
  const uploads = [];
  window.XMLHttpRequest = class {
    upload = {};
    open() {}
    setRequestHeader() {}
    send(file) {
      uploads.push(file.name);
      this.status = 200;
      this.responseText = JSON.stringify({ path: file.name });
      this.onload();
    }
  };
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  window.fetch = async (url, init) => {
    const route = new URL(url, location.href).pathname;
    if (route.endsWith("/terminal/config")) return json({ harnesses: [{ key: "codex", label: "Codex", flags: [] }], nodes: [], members: [] });
    if (route.endsWith("/me/ai-accounts")) return json({ accounts: [{ key: "codex", loggedIn, installed: true }] });
    if (route.endsWith("/sessions") && init?.method === "POST") {
      const { initialPrompt, projectName } = JSON.parse(init.body);
      posts.push([initialPrompt, projectName || ""]);
      return new Promise(resolve => { reply = resolve; });
    }
    return json({});
  };
  const tick = () => new Promise(resolve => setTimeout(resolve, 50));
  const tabs = Home.createTabs(document.getElementById("home"), document.createElement("aside"), {
    titleFor: title => ({ title, noAside: true }), onActivate() {}, onClose() {},
  });
  const home = tabs.add("#/");
  const host = home.center;
  Home.renderHome(host, { sessions: [], projects: [], loadedAt: 1 }, { text: "", onChange: v => { home.draft = v; } });
  await tick();
  const input = host.querySelector(".v2-launch-in");
  const send = host.querySelector(".v2-launch-send");
  const type = (value, field = input) => { field.value = value; field.dispatchEvent(new Event("input")); };
  const enter = () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  const paste = name => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["sample"], name, { type: "text/plain" }));
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData }));
  };
  const state = () => ({
    text: input.value, draft: home.draft, hash: location.hash, project: !!host.querySelector(".v2-dest-chip"),
    locked: input.readOnly || send.disabled || send.hasAttribute("aria-busy") || !!host.querySelector(".sending, .kbd, [inert]"),
  });
  type(" ");
  enter();
  await tick();
  const empty = posts.length;
  type("취소할 글");
  send.click();
  await tick();
  [...document.querySelectorAll(".cl-box button")].find(b => b.textContent === "취소").click();
  await tick();
  const cancelled = { ...state(), count: posts.length };
  loggedIn = true;
  type("가");
  send.click();
  await tick();
  const pending = input.readOnly && send.disabled && send.getAttribute("aria-busy") === "true" && !send.closest("[inert]");
  paste("pending.txt");
  tabs.add("#/s/other");
  if (!host.hidden) throw new Error("다른 탭으로 전환되지 않았습니다");
  reply(json({ session: { id: "one" } }));
  await tick();
  tabs.activate(tabs.find("#/"));
  if (host.hidden || !input.isConnected) throw new Error("보내던 홈으로 돌아오지 않았습니다");
  const returned = state();
  type("테스트", host.querySelector(".v2-dest-in"));
  host.querySelector(".v2-dest-row").click();
  paste("next.txt");
  await tick();
  type("다음 지시");
  enter();
  enter();
  await tick();
  const repeatLocked = input.readOnly && send.disabled;
  reply(json({ error: "생성 실패" }, 500));
  await tick();
  const failed = state();
  send.click();
  await tick();
  reply(json({ session: { id: "two" } }));
  await tick();
  return { empty, cancelled, pending, returned, repeatLocked, failed, posts, retried: state(), uploads,
    remaining: host.querySelectorAll(".pn-att-c").length };
}

const html = `<!doctype html><meta charset="utf-8"><div id="toasts"></div><div id="home"></div><pre id="out"></pre>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${exercise})().catch(e => ({ error: String(e.stack || e) })).then(r => {
  document.getElementById("out").textContent = JSON.stringify(r) + "ENDRESULT";
});</script>`;
const out = readOut(await dumpDom(chrome, { html, serve: true, prefix: "home-submit-" }));
assert.ok(out.text, out.out || "홈 전송 결과 없음");
const result = JSON.parse(out.text);
assert.ok(!result.error, result.error);
assert.equal(result.empty, 0);
assert.deepEqual(result.cancelled, { text: "취소할 글", draft: "취소할 글", locked: false, project: false, hash: "", count: 0 });
assert.ok(result.pending);
assert.deepEqual(result.returned, { text: "", draft: "", locked: false, project: false, hash: "#/s/one" });
assert.ok(result.repeatLocked);
assert.deepEqual(result.failed, { text: "다음 지시", draft: "다음 지시", locked: false, project: true, hash: "#/s/one" });
assert.deepEqual(result.uploads, ["next.txt"]);
assert.equal(result.remaining, 0);
assert.equal(result.posts.length, 3);
assert.deepEqual(result.posts[0], ["가", ""]);
assert.match(result.posts[1][0], /^다음 지시[\s\S]*next\.txt/);
assert.equal(result.posts[1][1], "테스트");
assert.deepEqual(result.posts[2], result.posts[1]);
assert.deepEqual(result.retried, { text: "", draft: "", locked: false, project: false, hash: "#/s/two" });
console.log("ok  홈 전송 중 탭 이동 · 중복 입력 방지 · 복귀 · 실패 후 재전송");
