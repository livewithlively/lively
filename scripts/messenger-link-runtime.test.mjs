#!/usr/bin/env node
// 메신저 본인 확인 화면(#6668, 런타임) — web/v2/messenger-link.ts 를 헤드리스 크롬에 세우고 가짜 서버의 답에 따라 무엇이 보이고 무엇을 보내는지 잰다.
//
// 사양(엣지 표 — 행마다 단언 하나 이상):
//  L1  이을 수 있는 링크        → 먼저 «확인만» 묻는다(confirm:false) · 메신저 이름이 보인다 · 사람이 누르기 전에는 잇지 않는다
//  L2  [내 계정과 잇기]         → confirm:true 로 한 번 · 두 번 눌러도 한 번 · 이어졌다고 말하고 단추가 사라진다
//  L3  이메일이 다른 링크       → 까닭을 말하고 단추가 없다
//  L4  이미 쓴 · 지난 링크      → 다시 받으라고 말하고 단추가 없다
//  L5  서버 오류               → 오류를 그대로 말한다(이어졌다고 하지 않는다)
//  L6  글이 없는 주소           → 서버에 묻지 않는다
//  L7  한 번짜리 글             → 주소창에서 곧바로 사라진다
//  L8  서버가 준 이름의 태그     → 글자로만 보인다
// fail-first(2026-12-21): LINK_MUT=eager(열자마자 잇는다)이면 L1 이, LINK_MUT=keepurl(주소를 지우지 않는다)이면 L7 이 빨간불이었다.
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 메신저 본인 확인 화면 검증 미실행"); process.exit(0); }

const MUT = {
  eager: ["ask(token, false).then(paint, failed);", "ask(token, true).then(paint, failed);"],
  keepurl: ["try { history.replaceState(null, '', location.pathname + location.search + '#/messenger-link'); } catch", "try { /* 변형 */ } catch"],
}[process.env.LINK_MUT || ""];
const mutate = { name: "link-mutate", setup(b) {
  b.onLoad({ filter: /web\/v2\/messenger-link\.ts$/ }, (a) => {
    let s = readFileSync(a.path, "utf8");
    if (MUT) { if (!s.includes(MUT[0])) throw new Error("변형할 줄을 못 찾았다(messenger-link.ts)"); s = s.replace(MUT[0], MUT[1]); }
    return { contents: s, loader: "ts" };
  });
} };
const bundle = (await build({
  stdin: { contents: "export { renderMessengerLink } from './web/v2/messenger-link.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "ML", write: false, platform: "browser", target: "es2020", logLevel: "silent", plugins: [mutate],
})).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {}, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)), calls = [];
  let answer = () => ({});
  window.fetch = async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url).replace(location.origin, ""), body });
    const r = answer(body);
    return new Response(JSON.stringify(r.json || r), { status: r.http || 200, headers: { "content-type": "application/json" } });
  };
  const s = document.createElement("script"); s.textContent = document.getElementById("src").textContent; document.head.append(s);
  const T = "tok_" + "a".repeat(30);
  const scene = async (reply, token) => {
    calls.length = 0; answer = reply;
    const host = document.createElement("div"); document.body.append(host);
    location.hash = "#/messenger-link/" + (token || "");
    ML.renderMessengerLink(host, token);
    const hash = location.hash;
    await sleep(60);
    const see = () => ({ title: host.querySelector("h1").textContent, text: host.textContent, buttons: [...host.querySelectorAll("button")].map((b) => b.textContent), tags: host.querySelectorAll("img").length, calls: calls.map((c) => c.body), urls: calls.map((c) => c.url), hash });
    return { host, see };
  };
  const ready = (b) => (b.confirm ? { status: "linked", messenger_name: "유하나", message: "이어졌어요. 이제 일할 수 있어요." } : { status: "ready", messenger_name: "유하나", message: "이 메신저 계정이 본인 것이면 잇기를 눌러 주세요." });
  { const v = await scene(ready, T); R.l1 = v.see(); const b = v.host.querySelector("button"); if (!b) throw new Error("단추가 없다: " + JSON.stringify(R.l1)); b.click(); b.click(); await sleep(60); R.l2 = v.see(); }
  R.l3 = (await scene(() => ({ status: "email_mismatch", messenger_name: "유하나", message: "메신저 이메일과 라이블리 이메일이 달라 여기서는 이을 수 없어요." }), T)).see();
  R.l4 = (await scene(() => ({ status: "expired", messenger_name: null, message: "이 링크는 이미 썼거나 시간이 지났어요. 메신저에서 다시 받아 주세요." }), T)).see();
  R.l5 = (await scene(() => ({ http: 503, json: { error: "잠시 뒤 다시 시도해 주세요" } }), T)).see();
  R.l6 = (await scene(ready, "")).see();
  R.l8 = (await scene(() => ({ status: "ready", messenger_name: "<img src=x onerror=1>", message: "눌러 주세요" }), T)).see();
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html><meta charset="utf-8"><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const res = readOut(await dumpDom(chrome, { html: PAGE, prefix: "messenger-link-", virtualTimeBudget: 20000 }));
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})`); process.exit(1); }
const R = JSON.parse(res.text), J = JSON.stringify;
let fail = 0;
const check = (cond, n, got) => { if (cond) console.log(`ok  ${n}`); else { fail++; console.error(`FAIL  ${n} — 실제 ${J(got)}`); } };
if (R.fatal) { console.error(`FAIL  장면이 던졌다 — ${R.fatal}`); process.exit(1); }
const conf = (v) => (v.calls || []).map((c) => c.confirm);

check(J(conf(R.l1)) === "[false]" && R.l1.urls[0].endsWith("/api/ui/me/messenger-link") && R.l1.text.includes("유하나") && J(R.l1.buttons) === J(["내 계정과 잇기"]), "L1 열면 확인만 하고 사람이 누르기를 기다린다", R.l1);
check(J(conf(R.l2)) === "[false,true]" && R.l2.title === "이어졌어요" && R.l2.buttons.length === 0, "L2 누르면 한 번만 잇고 결과를 말한다", R.l2);
check(R.l3.title === "여기서는 이을 수 없어요" && R.l3.buttons.length === 0 && R.l3.text.includes("이메일이 달라"), "L3 이메일이 다르면 까닭만 말한다", R.l3);
check(R.l4.title === "쓸 수 없는 링크예요" && R.l4.buttons.length === 0 && R.l4.text.includes("다시 받아"), "L4 지난 링크", R.l4);
check(R.l5.title === "확인하지 못했어요" && R.l5.buttons.length === 0 && !R.l5.text.includes("이어졌어요"), "L5 서버 오류를 이어졌다고 하지 않는다", R.l5);
check(R.l6.calls.length === 0 && R.l6.title === "쓸 수 없는 링크예요", "L6 글이 없으면 묻지 않는다", R.l6);
check(R.l1.hash === "#/messenger-link" && R.l3.hash === "#/messenger-link", "L7 한 번짜리 글은 주소창에서 곧바로 사라진다", [R.l1.hash, R.l3.hash]);
check(R.l8.tags === 0 && R.l8.text.includes("<img"), "L8 이름의 태그는 글자로만 보인다", R.l8);
console.log(`\n${fail ? "✗" : "✓"} 메신저 본인 확인 화면 — 실패 ${fail}`);
process.exit(fail ? 1 : 0);
