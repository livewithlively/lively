#!/usr/bin/env node
// 로그인한 사람을 읽는 사이에 주소의 # 뒤가 바뀌어도 로그인 창으로 보내지 않는다(web/main.ts route · boot) — 런타임.
//
//  오래 쉰 탭은 보던 주소로 되살아난 뒤 새 주소로 옮겨 간다. 그때 아직 읽는 중인 것을 로그인이 없는 것으로 보면,
//  로그인이 살아 있는데도 매니지드에서는 계정 서버의 로그인 화면으로 넘어간다(2027-01-01 운영에서 네 번 · 재현).
//   B1  답이 오기 전에 주소가 바뀐다          → 로그인 창을 띄우지 않고, 답이 오면 바뀐 주소를 연다
//   B2  서버가 503 이라 다시 묻는 사이에 바뀐다 → B1 과 같다
//   B3  읽는 사이에 바뀌었고 답이 401 이다      → 답이 온 뒤에 로그인 창을 띄운다. 그 뒤에 주소가 바뀌어도 그대로다
//   B4  주소가 바뀌지 않는다                  → 처음 주소를 연다
//   B5  새 셸에서 답이 오기 전에 주소가 바뀐다   → 로그인 창 없이 새 셸이 바뀐 주소의 화면을 연다
//  실제 앱 진입점(web/main.ts)과 index.html 을 그대로 싣는다. 가짜는 서버(fetch)뿐이다. 크롬이 없으면 건너뛴다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const js = buildSync({
  entryPoints: [path.join(ROOT, "web/main.ts")], define: { "import.meta.url": JSON.stringify("http://127.0.0.1/app/main.js") },
  bundle: true, format: "iife", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;
const SHELL = /<body[^>]*>([\s\S]*)<\/body>/.exec(readFileSync(path.join(ROOT, "public/index.html"), "utf8"))[1].replace(/<script[\s\S]*?<\/script>/gi, "");

async function PAGE_MAIN(how) {
  const R = { asks: 0 }, sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  let reply; const held = new Promise((done) => { reply = done; });
  window.fetch = async (url) => {
    if (new URL(String(url), location.href).pathname !== "/api/ui/me") return J({});
    R.asks++;
    if (how.retry && R.asks === 1) return J({ error: "잠시 뒤 다시" }, 503);
    if (!how.retry) await held;
    return how.signedOut ? J({}, 401) : J({ userId: 1, ui_mode: how.shell || "classic", name: "시험" });
  };
  history.replaceState(null, "", "#/dashboard");
  const now = () => ({ gate: !document.getElementById("gate").hidden, page: (how.shell ? document.body.dataset.ui && location.hash.slice(2) : document.body.dataset.route) || null });
  (new Function(document.getElementById("src").textContent))();
  await sleep(300);
  if (!how.still) location.hash = "#/moved";
  await sleep(300); R.asking = now();
  reply(); await sleep(3000); R.answered = now();
  if (how.signedOut) { location.hash = "#/again"; await sleep(300); R.later = now(); }
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}
const open = async (how) => {
  const dom = await dumpDom(chrome, { serve: true, prefix: "boot-hash-", virtualTimeBudget: 20000, html: `<!doctype html><html data-theme="light"><meta charset="utf-8">
<style>html,body{margin:0}[hidden]{display:none!important}</style>${SHELL}<pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${js.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})(${JSON.stringify(how)}).catch((e) => { document.getElementById("out").textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + "ENDRESULT"; });</script>` });
  const { text, out } = readOut(dom); assert.notEqual(text, null, `페이지가 결과를 내지 않았다(${out})`); return JSON.parse(text);
};
const quiet = { gate: false, page: null }, gate = { gate: true, page: null };
const CASES = [
  ["★ B1 답이 오기 전에 주소가 바뀌어도 로그인 창을 띄우지 않고 바뀐 주소를 연다", {}, { asks: 1, asking: quiet, answered: { gate: false, page: "moved" } }],
  ["★ B2 503 이라 다시 묻는 사이에 바뀌어도 같다", { retry: true }, { asks: 2, asking: quiet, answered: { gate: false, page: "moved" } }],
  ["★ B3 로그인이 없다는 답이 온 뒤에야 로그인 창을 띄우고, 그 뒤로는 그대로 둔다", { signedOut: true }, { asks: 1, asking: quiet, answered: gate, later: gate }],
  ["B4 주소가 그대로면 처음 주소를 연다", { still: true }, { asks: 1, asking: quiet, answered: { gate: false, page: "dashboard" } }],
  ["★ B5 새 셸도 로그인 창을 띄우지 않고 바뀐 주소에서 시작한다", { shell: "v2" }, { asks: 1, asking: quiet, answered: { gate: false, page: "moved" } }],
];
let bad = 0;
for (const [name, how, want] of CASES) {
  const got = await open(how);
  try { assert.deepEqual(got, want); console.log("ok  " + name); } catch { bad++; console.error(`FAIL  ${name}\n      지금 ${JSON.stringify(got)}\n      기대 ${JSON.stringify(want)}`); }
}
process.exit(bad ? 1 : 0);
