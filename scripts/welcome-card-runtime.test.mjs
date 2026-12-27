#!/usr/bin/env node
// #6207 홈의 «처음 설정이 끝나지 않았어요» 카드 — 실제 브라우저에서 [닫기] 를 눌러 본다(web/v2/welcome-card.ts).
//   K1 남은 사람 — 제목 · [이어서 하기] 링크 · [닫기] 단추(링크 안에 있지 않다)
//   K2 ★ [닫기] → 확인 창. [취소] 면 카드가 남고 아무것도 저장하지 않는다
//   K3 ★ 저장에 실패하면 카드가 남고 알림이 뜬다
//   K4 ★ [다시 안 보기] → 처음 설정 «마침» 을 저장하고 카드가 사라진다 · 다시 그려도 안 뜬다 · 주소 그대로
//   K5 옛 [닫기] 표식이 있는 사람 · 남은 것이 없는 사람 — 카드 없음
//  크롬이 없는 면에서는 건너뛴다.
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";
import { livelyNames } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
//  카드는 걸음과 마침을 가져오기 앱에 묻는다(askAppUi). 여기서는 앱의 입구를 함께 묶어 그 답(functions)을 그대로 쓴다.
const bundle = (await build({
  stdin: { contents: "export { welcomeResumeRow } from './web/v2/welcome-card.ts'; export { state } from './web/core.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "W", write: false, platform: "browser", target: "es2020", logLevel: "silent",
  alias: livelyNames(ROOT), loader: { ".css": "empty" },
  plugins: [{ name: "app", setup(b) {
    b.onResolve({ filter: /\/app-ui\.js$/ }, (a) => (/welcome-card\.ts$/.test(a.importer) ? { path: "app-ui", namespace: "app" } : undefined));
    b.onLoad({ filter: /./, namespace: "app" }, () => ({ contents: "import { functions } from './apps/builtin/connect/ui/main.ts'; export const askAppUi = async (name, ...a) => functions[name](...a);", loader: "ts", resolveDir: ROOT }));
  } }],
})).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const calls = [];
  let failSave = false;
  const nap = (ms = 80) => new Promise((z) => setTimeout(z, ms));
  window.fetch = async (url, init) => {
    const p = new URL(String(url), "http://x.test").pathname;
    if (init && init.method === "POST") calls.push({ p, body: String(init.body || "") });
    if (failSave && p === "/api/ui/me/welcome" && init?.method === "POST") return new Response('{"error":"x"}', { status: 500, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ ok: true, accounts: [], apps: [], repos: [], sources: [], progress: null }), { status: 200, headers: { "content-type": "application/json" } });
  };
  localStorage.setItem("lively_ui_token", "t");
  const W = (new Function(document.getElementById("src").textContent + "\n;return W;"))();
  const slot = document.getElementById("slot");
  const draw = (me) => { W.state.me = me; const row = W.welcomeResumeRow(); slot.replaceChildren(...(row ? [row] : [])); return row; };
  const me = { welcome_pending: true, userId: "u", scopes: ["read"] };
  draw(me);
  const close = slot.querySelector("button.v2-resume-close");
  R.title = slot.querySelector(".v2-resume-t")?.textContent;
  R.go = slot.querySelector("a.v2-resume-go")?.getAttribute("href");
  R.close = close?.textContent;
  R.nested = !!close?.closest("a");
  const before = location.hash;
  const dialog = () => document.querySelector(".ov-confirm-body")?.closest("[role=dialog], [role=alertdialog]") || document.querySelector(".ov-confirm-body")?.parentElement;
  const button = (label) => [...(dialog()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label);
  const ask = async () => { slot.querySelector("button.v2-resume-close").click(); await nap(); };
  const saved = () => calls.filter((c) => c.p === "/api/ui/me/welcome").map((c) => JSON.parse(c.body));

  await ask();
  R.asked = dialog()?.textContent ?? "";
  button("취소")?.click(); await nap(400);
  R.kept = slot.childElementCount === 1 && !slot.querySelector("button.v2-resume-close").disabled;
  R.cancelPosts = calls.length;

  failSave = true;
  await ask(); button("다시 안 보기")?.click(); await nap(400);
  R.failKept = slot.childElementCount === 1 && !slot.querySelector("button.v2-resume-close").disabled;
  R.failToast = document.body.textContent.includes("저장하지 못했어요");
  failSave = false; calls.length = 0;

  await ask(); button("다시 안 보기")?.click(); await nap(600);
  R.gone = slot.childElementCount === 0;
  R.again = !!draw(me);
  R.hash = location.hash === before;
  R.posts = saved();
  R.marks = calls.filter((c) => c.p === "/api/ui/me/liv-profile").map((c) => JSON.parse(c.body));
  R.hidden = !!draw({ welcome_pending: true, welcome_card_hidden: true, userId: "u2" });
  R.done = !!draw({ welcome_pending: false, userId: "u3" });
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const html = `<!doctype html><meta charset="utf-8"><body><div id="slot"></div><div id="toasts"></div><pre id="out"></pre>
<script type="text/plain" id="src">${bundle.replace(/<\/script/g, "<\\/script")}</script><script>(${PAGE_MAIN.toString()})();</script>`;
const res = readOut(await dumpDom(chrome, { html, prefix: "welcome-card-" }));
if (res.text === null) { console.log(`FAIL K0 화면이 끝까지 돌지 않았다 ${res.out ?? ""}\n\n0 passed, 1 failed`); process.exit(1); }
const R = JSON.parse(res.text);
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n")[0]}`); } };
t("K1 제목 · [이어서 하기] · [닫기]", () => {
  assert.equal(R.title, "처음 설정이 끝나지 않았어요");
  assert.equal(R.go, "#/welcome?resume=1");
  assert.equal(R.close, "닫기");
  assert.equal(R.nested, false);
});
t("K2 [닫기] → 확인 창, [취소] 면 그대로", () => {
  assert.match(R.asked, /이 안내를 다시 띄우지 않을까요/);
  assert.doesNotMatch(R.asked, /마친 것으로 저장/);
  assert.equal(R.kept, true);
  assert.equal(R.cancelPosts, 0);
});
t("K3 저장 실패 — 카드가 남고 알린다", () => { assert.equal(R.failKept, true); assert.equal(R.failToast, true); });
t("K4 [다시 안 보기] — 마침을 저장하고 사라진다", () => {
  assert.equal(R.gone, true);
  assert.equal(R.again, false);
  assert.equal(R.hash, true);
  assert.deepEqual(R.posts, [{ name: null, next: "later" }]);
  assert.deepEqual(R.marks, [{ share_guide_seen: true, welcome_film_seen: true }]);
});
t("K5 옛 표식 · 남은 것 없는 사람에겐 없다", () => { assert.equal(R.hidden, false); assert.equal(R.done, false); });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
