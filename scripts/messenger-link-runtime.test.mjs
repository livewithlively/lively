#!/usr/bin/env node
// 슬랙 계정 연결 화면(#6668 · #6709, 런타임) — web/v2/messenger-link.ts 를 헤드리스 크롬에 세우고 가짜 서버의 답에 따라 무엇이 보이고 무엇을 보내는지 잰다.
//
// 사양(엣지 표 — 행마다 단언 하나 이상):
//  L1  이을 수 있는 링크        → 먼저 «확인만» 묻는다(confirm:false) · 두 계정의 이름과 이메일이 보인다 · 사람이 누르기 전에는 잇지 않는다
//  L2  [연결하기]               → confirm:true 로 한 번 · 두 번 눌러도 한 번 · 이어졌다고 말하고 단추가 사라진다
//  L3  이메일이 다른 링크       → 까닭을 말하고 단추가 없다
//  L4  이미 쓴 · 지난 링크      → 다시 받으라고 말하고 단추가 없다
//  L5  서버 오류               → 오류를 그대로 말한다(이어졌다고 하지 않는다)
//  L6  글이 없는 주소           → 서버에 묻지 않는다
//  L7  한 번짜리 글             → 주소창에서 곧바로 사라진다
//  L8  서버가 준 이름의 태그     → 글자로만 보인다
//  L9  이메일이 다르다           → 누르면 번호와 [번호 복사] · [슬랙 열기]가 보인다 · 이어졌다고 하지 않는다
//  L10 번호를 보낸 뒤            → 되묻기는 늘 확인만(confirm:false) · 되묻다 한 번 실패해도 이어 묻는다 · 이어지면 화면이 바뀌고 더 묻지 않는다
//  L11 번호가 끝났다             → 끝난 링크라고 말하고 번호를 걷는다
//  L12 셸 없이 여는 판정         → 이 화면의 주소만 · 글의 꼴이 다르면 빈 글(끝난 링크로 보인다)
//  L14 번호를 받아 둔 링크를 다시 열었다 → 번호는 다시 오지 않으므로 [새 번호 받기]를 준다(갇히지 않는다)
//  L13 슬랙 주소                 → https 가 아니면 단추를 만들지 않는다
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
  stdin: { contents: "export { linkTokenOf, renderMessengerLink } from './web/v2/messenger-link.ts';", resolveDir: ROOT, loader: "ts" },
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
    const see = () => ({ title: host.querySelector("h1").textContent, text: host.textContent, buttons: [...host.querySelectorAll("button")].map((b) => b.textContent), links: [...host.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]), tags: host.querySelectorAll("img").length, calls: calls.map((c) => c.body), urls: calls.map((c) => c.url), hash });
    return { host, see };
  };
  const CHAT = "https://slack.com/app_redirect?app=A1&team=T1", two = { messenger_name: "유하나", messenger_email: "ha•••@snu.example", member_name: "유하나 대리", member_email: "hana@corp.example", chat_url: CHAT };
  const ready = (b) => (b.confirm ? { ...two, status: "linked", message: "슬랙으로 돌아가 리브에게 할 일을 말해 주세요." } : { ...two, status: "ready", needs_code: false, message: "두 계정이 모두 본인 것이면 연결해 주세요." });
  { const v = await scene(ready, T); R.l1 = v.see(); const b = v.host.querySelector("button"); if (!b) throw new Error("단추가 없다: " + JSON.stringify(R.l1)); b.click(); b.click(); await sleep(60); R.l2 = v.see(); }
  R.l3 = (await scene(() => ({ status: "email_mismatch", messenger_name: "유하나", message: "메신저 이메일과 라이블리 이메일이 달라 여기서는 이을 수 없어요." }), T)).see();
  R.l4 = (await scene(() => ({ status: "expired", messenger_name: null, message: "이 링크는 이미 썼거나 시간이 지났어요. 메신저에서 다시 받아 주세요." }), T)).see();
  R.l5 = (await scene(() => ({ http: 503, json: { error: "잠시 뒤 다시 시도해 주세요" } }), T)).see();
  R.l6 = (await scene(ready, "")).see();
  R.l8 = (await scene(() => ({ status: "ready", messenger_name: "<img src=x onerror=1>", message: "눌러 주세요" }), T)).see();
  { let n = 0; const v = await scene((b) => { if (b.confirm) return { ...two, status: "code", code: "048213", code_minutes: 10, message: "이 번호를 보내면 연결돼요." };
      n++; return n === 1 ? { ...two, status: "ready", needs_code: true, message: "이메일이 서로 달라요." } : n === 2 ? { ...two, status: "code", message: "기다린다" } : n === 3 ? { http: 503, json: { error: "잠깐" } } : { ...two, status: "linked", message: "끝" }; }, T);
    v.host.querySelector("button").click(); await sleep(60); R.l9 = v.see(); await sleep(2100); R.l10a = v.see(); await sleep(2100); R.l10b = v.see(); await sleep(2100); R.l10c = v.see(); await sleep(4500); R.l10d = v.see(); }
  { let n = 0; const v = await scene((b) => (b.confirm ? { ...two, chat_url: "javascript:alert(1)", status: "code", code: "111222", message: "보내 주세요" } : n++ === 0 ? { ...two, status: "ready", message: "" } : { status: "expired", messenger_name: null, message: "시간이 지났어요" }), T);
    v.host.querySelector("button").click(); await sleep(60); R.l13 = v.see(); await sleep(2100); R.l11 = v.see(); }
  { const v = await scene((b) => (b.confirm ? { ...two, status: "code", code: "333444", message: "보내 주세요" } : { ...two, status: "code", message: "기다린다" }), T); R.l14 = v.see(); v.host.querySelector("button").click(); await sleep(60); R.l14b = v.see(); }
  R.l12 = ["#/messenger-link/" + T, "#/messenger-link/" + T + "?x=1", "#/messenger-link", "#/messenger-link/짧다", "#/messenger-linkx/" + T, "#/", "", "#/s/messenger-link"].map((h) => ML.linkTokenOf(h)).map((x) => (x === T ? "T" : x));
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html><meta charset="utf-8"><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const res = readOut(await dumpDom(chrome, { html: PAGE, prefix: "messenger-link-", virtualTimeBudget: 40000 }));
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})`); process.exit(1); }
const R = JSON.parse(res.text), J = JSON.stringify;
let fail = 0;
const check = (cond, n, got) => { if (cond) console.log(`ok  ${n}`); else { fail++; console.error(`FAIL  ${n} — 실제 ${J(got)}`); } };
if (R.fatal) { console.error(`FAIL  장면이 던졌다 — ${R.fatal}`); process.exit(1); }
const conf = (v) => (v.calls || []).map((c) => c.confirm);

check(J(conf(R.l1)) === "[false]" && R.l1.urls[0].endsWith("/api/ui/me/messenger-link") && ["유하나", "ha•••@snu.example", "유하나 대리", "hana@corp.example"].every((x) => R.l1.text.includes(x)) && J(R.l1.buttons) === J(["연결하기"]), "L1 열면 확인만 하고 사람이 누르기를 기다린다", R.l1);
check(J(conf(R.l2)) === "[false,true]" && R.l2.title === "계정을 연결했어요" && R.l2.buttons.length === 0 && R.l2.links[0][0] === "슬랙 열기", "L2 누르면 한 번만 잇고 결과를 말한다", R.l2);
check(R.l3.title === "연결할 수 없어요" && R.l3.buttons.length === 0 && R.l3.text.includes("이메일이 달라"), "L3 이메일이 다르면 까닭만 말한다", R.l3);
check(R.l4.title === "쓸 수 없는 링크예요" && R.l4.buttons.length === 0 && R.l4.text.includes("다시 받아"), "L4 지난 링크", R.l4);
check(R.l5.title === "확인하지 못했어요" && R.l5.buttons.length === 0 && !R.l5.text.includes("연결했어요"), "L5 서버 오류를 이어졌다고 하지 않는다", R.l5);
check(R.l6.calls.length === 0 && R.l6.title === "쓸 수 없는 링크예요", "L6 글이 없으면 묻지 않는다", R.l6);
check(R.l1.hash === "#/messenger-link" && R.l3.hash === "#/messenger-link", "L7 한 번짜리 글은 주소창에서 곧바로 사라진다", [R.l1.hash, R.l3.hash]);
check(R.l8.tags === 0 && R.l8.text.includes("<img"), "L8 이름의 태그는 글자로만 보인다", R.l8);
check(R.l9.text.includes("048 213") && J(R.l9.buttons) === J(["번호 복사"]) && J(R.l9.links) === J([["슬랙 열기", "https://slack.com/app_redirect?app=A1&team=T1"]]) && !R.l9.text.includes("연결했어요"), "L9 이메일이 다르면 번호를 보인다", R.l9);
check(R.l10a.text.includes("048 213") && R.l10b.text.includes("048 213") && R.l10c.title === "계정을 연결했어요" && J(conf(R.l10c)) === J([false, true, false, false, false]) && R.l10d.calls.length === R.l10c.calls.length, "L10 이어질 때까지 확인만 되묻고, 이어지면 멈춘다", [R.l10a, R.l10b, R.l10c, R.l10d]);
check(R.l11.title === "쓸 수 없는 링크예요" && !R.l11.text.includes("111 222"), "L11 번호가 끝나면 걷는다", R.l11);
check(J(R.l12) === J(["T", "T", "", "", null, null, null, null]), "L12 이 화면의 주소만 셸 없이 연다", R.l12);
check(J(R.l14.buttons) === J(["새 번호 받기"]) && J(conf(R.l14)) === "[false]" && R.l14b.text.includes("333 444"), "L14 번호를 받아 둔 링크를 다시 열면 새 번호를 받는다", [R.l14, R.l14b]);
check(R.l13.links.length === 0 && R.l13.text.includes("111 222"), "L13 https 가 아닌 주소로는 단추를 만들지 않는다", R.l13);
console.log(`\n${fail ? "✗" : "✓"} 슬랙 계정 연결 화면 — 실패 ${fail}`);
process.exit(fail ? 1 : 0);
