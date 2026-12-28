// #6565 — 휴대폰 공유 창(?share=1)의 웹 한 장: 앱이 넘긴 파일 · 글을 홈의 시키는 칸에 싣고, 바이트는 앱에 맡기고, 보내면 앱에 알린다.
import assert from "node:assert/strict";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬이 없어 공유 창 검증을 건너뜁니다"); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: "export { renderShareSheet, renderShareSignedOut } from './web/v2/share-sheet.ts';", resolveDir: path.resolve(import.meta.dirname, "..") },
  bundle: true, format: "iife", globalName: "Share", write: false, platform: "browser", target: "es2020",
  define: { "import.meta.url": "location.href" },
}).outputFiles[0].text;

const GB = 1024 * 1024 * 1024;

async function exercise(GB) {
  const sessions = [];
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  window.fetch = async (url, init) => {
    const route = new URL(url, location.href).pathname;
    if (route.endsWith("/terminal/config")) return json({ harnesses: [{ key: "codex", label: "Codex", flags: [] }], nodes: [], members: [] });
    if (route.endsWith("/me/ai-accounts")) return json({ accounts: [{ key: "codex", loggedIn: true, installed: true }] });
    if (route.endsWith("/v6/projects")) return json({ projects: [] });
    if (route.endsWith("/sessions") && init?.method === "POST") {
      const { initialPrompt } = JSON.parse(init.body);
      sessions.push(initialPrompt);
      return json({ session: { id: "s" + sessions.length } });
    }
    return json({});
  };
  const tick = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
  const share = detail => window.dispatchEvent(new CustomEvent("lively:share", { detail }));
  const toasts = () => document.getElementById("toasts").textContent;
  let missedNotes = 0;
  new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (/받지 못했습니다/.test(n.textContent)) missedNotes++; }).observe(document.getElementById("toasts"), { childList: true });
  const chipsOf = root => [...root.querySelectorAll(".att-tile")].map(t => { const g = t.querySelector(".att-ring"); return t.querySelector(".att-n").textContent + (g.hidden ? "" : " · " + g.getAttribute("aria-valuenow") + "%"); });
  const mount = () => { const r = document.createElement("div"); document.body.append(r); Share.renderShareSheet(r); return r; };

  // ── iOS 다리 ──
  const ios = [];
  window.webkit = { messageHandlers: { livelyShare: { postMessage: m => ios.push(JSON.parse(JSON.stringify(m))) } } };
  window.__livelyShare = {
    text: "https://example.com/x",
    files: [
      { id: "a1", name: "사진.png", size: 10, type: "image/png" },
      { id: "a2", name: "사진.png", size: 20, type: "image/png" },
      { name: "아이디없음.txt", size: 1 },
      "문자열",
      { id: "max", name: "꽉참.bin", size: GB },
      { id: "over", name: "넘침.mov", size: GB + 1 },
    ],
    missed: 2,
  };
  const root = mount();
  await tick();
  const input = root.querySelector(".v2-launch-in");
  const send = root.querySelector(".v2-launch-send");
  const r = { text: input.value, firstChips: chipsOf(root), uploads: ios.filter(m => m.op === "upload"), origin: location.origin, toastBig: toasts() };

  // W6 — 꽉 찬 파일 칩의 ✕
  const maxChip = [...root.querySelectorAll(".att-tile")].find(c => c.textContent.includes("꽉참"));
  maxChip.querySelector(".att-x").click();
  await tick();
  r.afterCancel = { chips: chipsOf(root), cancels: ios.filter(m => m.op === "cancel-upload") };

  // W7 · W8 — 진행 · 모르는 id
  share({ id: "a1", pct: 40 });
  share({ id: "zzz", ok: true, body: { path: "x", ref: "nope" } });
  await tick();
  r.progress = chipsOf(root);

  // W9 — 올리는 중 보내기
  input.value = "이 사진 정리해 줘"; input.dispatchEvent(new Event("input"));
  send.click();
  await tick();
  r.sessionsWhileBusy = sessions.length;

  // W10 — a2 실패
  share({ id: "a2", ok: false, error: "서버가 받지 않았어요(500)" });
  await tick();
  r.afterFail = { chips: chipsOf(root), toast: toasts() };

  // W11 — a1 성공 → 보내기
  share({ id: "a1", ok: true, body: { path: "uploads/사진.png", ref: "f:123" } });
  await tick();
  r.doneChips = chipsOf(root);
  send.click();
  await tick(1400);
  r.sent = { sessions: [...sessions], ops: ios.map(m => m.op), page: root.textContent, link: !!root.querySelector("a.v2-relay-alt") };

  // W12 — 새 창의 취소 단추
  window.__livelyShare = { text: "", files: [] };
  const root2 = mount();
  await tick();
  root2.querySelector(".v2-share-cancel").click();
  r.closeOps = ios.slice(-1).map(m => m.op);

  // W13 — 안드로이드 다리
  delete window.webkit; delete window.__livelyShare;
  const android = [];
  window.livelyShareAndroid = {
    payload: () => JSON.stringify({ text: "", files: [{ id: "d1", name: "문서.pdf", size: 5, type: "application/pdf" }] }),
    post: s => { if (typeof s !== "string") throw new Error("안드로이드 다리는 글만 받는다"); android.push(JSON.parse(s)); },
  };
  const root3 = mount();
  await tick();
  r.android = { chips: chipsOf(root3), ops: android };

  // W14 — 다리 없음
  delete window.livelyShareAndroid;
  const root4 = mount();
  await tick();
  const in4 = root4.querySelector(".v2-launch-in");
  in4.value = "브라우저에서 보냄"; in4.dispatchEvent(new Event("input"));
  root4.querySelector(".v2-launch-send").click();
  await tick(400);
  r.missedNotes = missedNotes;
  const link = root4.querySelector("a.v2-relay-alt");
  r.browser = { page: root4.textContent, href: link ? link.getAttribute("href") : null, sessions: sessions.length };
  return r;
}

// W15 — 중앙 컴퓨터에 그 AI 로그인이 없는 사람: 공유 창에는 가져오기 화면을 열어 줄 셸이 없다. [중앙 컴퓨터에 로그인] 이 말없이 끝나면 안 된다.
async function needLogin() {
  const sessions = [], ios = [];
  const json = (data) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
  window.fetch = async (url, init) => {
    const route = new URL(url, location.href).pathname;
    if (route.endsWith("/terminal/config")) return json({ harnesses: [{ key: "claude", label: "Claude", flags: [] }], nodes: [], members: [] });
    if (route.endsWith("/me/ai-accounts")) return json({ accounts: [{ key: "claude", loggedIn: false, installed: true }] });
    if (route.endsWith("/v6/projects")) return json({ projects: [] });
    if (route.endsWith("/sessions") && init?.method === "POST") { sessions.push(init.body); return json({ session: { id: "s1" } }); }
    return json({});
  };
  const tick = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
  window.webkit = { messageHandlers: { livelyShare: { postMessage: m => ios.push(m.op) } } };
  window.__livelyShare = { text: "", files: [] };
  const root = document.createElement("div"); document.body.append(root); Share.renderShareSheet(root);
  await tick(200);
  const input = root.querySelector(".v2-launch-in");
  input.value = "쓰던 글"; input.dispatchEvent(new Event("input"));
  root.querySelector(".v2-launch-send").click();
  await tick(600);
  const login = document.querySelector("[data-act=login]");
  const asked = !!login;
  if (login) login.click();
  await tick(200);
  return { asked, toast: document.getElementById("toasts").textContent, text: input.value, alive: input.isConnected, hash: location.hash, sessions: sessions.length, ops: ios };
}

// W16 — 로그인이 풀린 채 공유: 전체 화면으로 들어온 판에서는 #app 이 아직 감춰져 있다(셸이 서기 전의 401). 안내가 사람 눈에 보여야 한다.
async function signedOut() {
  const ops = [];
  window.webkit = { messageHandlers: { livelyShare: { postMessage: m => ops.push(m.op) } } };
  const app = document.createElement("div"); app.id = "app"; app.hidden = true;
  app.innerHTML = '<div id="v2-root" hidden></div>'; document.body.append(app);
  Share.renderShareSignedOut();
  const t = document.querySelector(".v2-relay-title"), b = t.getBoundingClientRect();
  return { title: t.textContent, seen: b.width > 0 && b.height > 0, ops };
}

const page = (fn, arg = "") => `<!doctype html><meta charset="utf-8"><div id="toasts"></div><pre id="out"></pre>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${fn})(${arg}).catch(e => ({ error: String(e.stack || e) })).then(r => {
  document.getElementById("out").textContent = JSON.stringify(r) + "ENDRESULT";
});</script>`;
const run = async (fn, arg) => {
  const out = readOut(await dumpDom(chrome, { html: page(fn, arg), serve: true, prefix: "share-sheet-" }));
  assert.ok(out.text, out.out || "공유 창 결과 없음");
  const got = JSON.parse(out.text);
  assert.ok(!got.error, got.error);
  return got;
};
const [r, nl, so] = await Promise.all([run(exercise, GB), run(needLogin), run(signedOut)]);

// W2
assert.equal(r.text, "https://example.com/x");
// W1 · W3 · W4 · W5
assert.equal(r.firstChips.length, 3, "사진 2 + 꽉 찬 1 — 모양 틀린 것 · 넘친 것은 칩이 없다: " + JSON.stringify(r.firstChips));
assert.deepEqual(r.uploads.map(u => u.id), ["a1", "a2", "max"]);
const names = r.uploads.map(u => new URL(u.url).searchParams.get("path"));
for (const u of r.uploads) {
  assert.ok(u.url.startsWith(r.origin + "/"), "앱이 부를 절대 주소: " + u.url);
  assert.equal(new URL(u.url).searchParams.get("root"), "personal");
}
assert.equal(new Set(names).size, 3, "겹친 이름은 다른 이름으로: " + JSON.stringify(names));
assert.ok(names.every(n => n.startsWith("uploads/")));
assert.match(r.toastBig, /넘침\.mov[\s\S]*너무 큽니다/);
// W17 — 앱이 못 받은 파일은 말없이 빠지지 않는다
assert.match(r.toastBig, /파일 2개는 받지 못했습니다/);
// W6
assert.deepEqual(r.afterCancel.cancels, [{ op: "cancel-upload", id: "max" }]);
assert.equal(r.afterCancel.chips.length, 2);
// W7 · W8
assert.ok(r.progress.some(c => /사진\.png · 40%$/.test(c)), JSON.stringify(r.progress));
assert.equal(r.progress.length, 2);
// W9
assert.equal(r.sessionsWhileBusy, 0);
// W10
assert.equal(r.afterFail.chips.length, 1);
assert.match(r.afterFail.toast, /파일을 올리지 못했습니다\. 서버가 받지 않았어요\(500\)/);
// W11
assert.deepEqual(r.doneChips, ["사진.png"]);
assert.equal(r.sent.sessions.length, 1, "세션을 한 번 만들었다(배선)");
assert.match(r.sent.sessions[0], /^이 사진 정리해 줘[\s\S]*\[lively:f:123\]/);
assert.ok(!/nope/.test(r.sent.sessions[0]), "모르는 id 의 결과는 실리지 않는다");
assert.equal(r.sent.ops.filter(o => o === "sent").length, 1);
assert.match(r.sent.page, /보냈습니다/);
assert.equal(r.sent.link, false, "앱 안에서는 앱이 창을 닫는다 — 세션 보기 길을 주지 않는다");
// W12
assert.deepEqual(r.closeOps, ["close"]);
// W13
assert.equal(r.android.chips.length, 1);
assert.deepEqual(r.android.ops.map(o => o.op), ["upload", "ready"], "안드로이드 다리로 간 것(배선)");
assert.equal(r.android.ops[0].op, "upload");
assert.equal(r.android.ops[0].id, "d1");
// W14
assert.match(r.browser.page, /보냈습니다/);
assert.equal(r.browser.sessions, 2);
assert.equal(r.missedNotes, 1, "못 받은 파일이 없는 창에서는 말하지 않는다");
assert.match(r.browser.href || "", /#\/s\/s2$/);
// W15
assert.equal(nl.asked, true, "로그인이 필요하다는 창이 떴다(배선)");
assert.match(nl.toast, /라이블리 앱을 열어/, "공유 창에서 못 하는 일은 앱에서 하라고 말한다: " + nl.toast);
assert.equal(nl.text, "쓰던 글"); assert.equal(nl.alive, true, "쓰던 칸이 그대로 있다");
assert.equal(nl.hash, ""); assert.equal(nl.sessions, 0);
assert.ok(!nl.ops.includes("sent") && !nl.ops.includes("close"), "보내지도 닫지도 않는다: " + nl.ops);
// W16
assert.match(so.title, /로그인이 필요합니다/);
assert.equal(so.seen, true, "로그인 안내가 감춰진 칸 안에 그려지면 빈 창만 보인다");
assert.deepEqual(so.ops, ["ready"]);
console.log("ok  공유 창 — 받은 것 싣기 · 앱에 올리기 맡기기 · 진행 · 실패 · 취소 · 보내기 · 안드로이드 · 브라우저");
